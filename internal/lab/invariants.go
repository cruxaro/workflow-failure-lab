package lab

import "fmt"

// Policy names the guarantees an operator expects of one synthetic scenario.
type Policy struct {
	Version    int        `json:"version"`
	Properties []Property `json:"properties"`
}

type Property struct {
	ID   string `json:"id"`
	Kind string `json:"kind"`
	Key  string `json:"key,omitempty"`
}

type Finding struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	Key         string `json:"key,omitempty"`
	Status      string `json:"status"`
	EventSeqs   []int  `json:"eventSeqs"`
	ReceiptSeqs []int  `json:"receiptSeqs"`
}

func operationKey(s Step) string {
	if s.OperationKey != "" {
		return s.OperationKey
	}
	return s.ID
}

func DefaultPolicy(s Scenario) Policy {
	p := Policy{Version: 1, Properties: []Property{}}
	keys := map[string]bool{}
	for _, step := range s.Steps {
		if step.Action == Assert {
			continue
		}
		k := operationKey(step)
		if keys[k] {
			continue
		}
		keys[k] = true
		p.Properties = append(p.Properties, Property{"once-" + k, "at-most-one-commit", k}, Property{"ack-" + k, "ack-has-receipt", k})
	}
	if len(p.Properties) == 0 {
		p.Properties = append(p.Properties, Property{"complete", "must-complete", ""})
	}
	return p
}

func ValidatePolicy(s Scenario, p Policy) error {
	if p.Version != 1 || len(p.Properties) < 1 || len(p.Properties) > 64 {
		return fmt.Errorf("policy requires version 1 and 1 to 64 properties")
	}
	keys := map[string]bool{}
	for _, step := range s.Steps {
		if step.Action != Assert {
			keys[operationKey(step)] = true
		}
	}
	ids := map[string]bool{}
	for i, v := range p.Properties {
		if len(v.ID) > 64 || len(v.ID) == 0 || ids[v.ID] {
			return fmt.Errorf("invalid or repeated policy ID at index %d", i)
		}
		for j, c := range v.ID {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || j > 0 && (c >= '0' && c <= '9' || c == '-' || c == '_')) {
				return fmt.Errorf("invalid policy ID at index %d", i)
			}
		}
		ids[v.ID] = true
		switch v.Kind {
		case "at-most-one-commit", "ack-has-receipt":
			if !keys[v.Key] {
				return fmt.Errorf("property %s requires a mutating operation key in this scenario", v.ID)
			}
		case "must-complete", "fenced-acks":
			if v.Key != "" {
				return fmt.Errorf("%s takes no operation key", v.Kind)
			}
		default:
			return fmt.Errorf("unknown property kind at index %d", i)
		}
	}
	return nil
}

// Evaluate inspects a recording already obtained from the scheduler or verified by replay.
// A witness remains conclusive even when subsequent events were interrupted.
func Evaluate(r Recording, p Policy) ([]Finding, error) {
	if err := ValidatePolicy(r.Scenario, p); err != nil {
		return nil, err
	}
	steps := map[string]Step{}
	for _, s := range r.Scenario.Steps {
		steps[s.ID] = s
	}
	receipts := map[int]Receipt{}
	for _, v := range r.Receipts {
		if _, ok := receipts[v.Seq]; ok || v.Seq < 1 {
			return nil, fmt.Errorf("invalid receipt sequence")
		}
		receipts[v.Seq] = v
	}
	terminal := r.Outcome.Status == Succeeded || r.Outcome.Status == Failed
	result := make([]Finding, 0, len(p.Properties))
	for _, v := range p.Properties {
		f := Finding{v.ID, v.Kind, v.Key, "inconclusive", []int{}, []int{}}
		switch v.Kind {
		case "fenced-acks":
			live := map[string]Event{}
			witnessed := false
			for _, e := range r.Events {
				if e.Source != "engine" {
					continue
				}
				start, held := live[e.Step]
				switch e.Kind {
				case "attempt_started":
					if held {
						f.Status = "violated"
						f.EventSeqs = append(f.EventSeqs, start.Seq, e.Seq)
					}
					live[e.Step] = e
				case "acknowledged":
					witnessed = true
					step, known := steps[e.Step]
					if !held || !known || e.Token == "" || e.Token != start.Token || e.Attempt != start.Attempt || e.Worker != start.Worker || e.TimeMS < start.TimeMS || e.TimeMS-start.TimeMS >= step.TimeoutMS {
						f.Status = "violated"
						if held {
							f.EventSeqs = append(f.EventSeqs, start.Seq)
						}
						f.EventSeqs = append(f.EventSeqs, e.Seq)
					}
					delete(live, e.Step)
				case "attempt_aborted", "lease_timeout":
					if held && start.Token == e.Token && start.Attempt == e.Attempt {
						delete(live, e.Step)
					}
				}
			}
			if terminal && witnessed && f.Status != "violated" {
				f.Status = "passed"
			}
		case "must-complete":
			if terminal {
				if r.Outcome.Status == Succeeded {
					f.Status = "passed"
				} else {
					f.Status = "violated"
				}
			}
			for _, e := range r.Events {
				if e.Kind == "run_succeeded" || e.Kind == "run_failed" {
					f.EventSeqs = append(f.EventSeqs, e.Seq)
				}
			}
		case "at-most-one-commit":
			for _, rc := range r.Receipts {
				if rc.Key == v.Key {
					f.ReceiptSeqs = append(f.ReceiptSeqs, rc.Seq)
				}
			}
			if len(f.ReceiptSeqs) > 1 {
				f.Status = "violated"
			} else if terminal && len(f.ReceiptSeqs) == 1 {
				f.Status = "passed"
			}
			for _, e := range r.Events {
				if rc, ok := receipts[e.Receipt]; ok && rc.Key == v.Key {
					f.EventSeqs = append(f.EventSeqs, e.Seq)
				}
			}
		case "ack-has-receipt":
			seen := map[int]bool{}
			for _, e := range r.Events {
				s, ok := steps[e.Step]
				if !ok || s.Action == Assert || operationKey(s) != v.Key || e.Kind != "acknowledged" {
					continue
				}
				f.EventSeqs = append(f.EventSeqs, e.Seq)
				rc, ok := receipts[e.Receipt]
				if ok && !seen[rc.Seq] {
					f.ReceiptSeqs = append(f.ReceiptSeqs, rc.Seq)
					seen[rc.Seq] = true
				}
				if !ok || rc.Key != v.Key || rc.Action != s.Action || rc.Target != s.Target || rc.TimeMS > e.TimeMS {
					f.Status = "violated"
				}
			}
			if terminal && len(f.EventSeqs) > 0 && f.Status != "violated" {
				f.Status = "passed"
			}
		}
		result = append(result, f)
	}
	return result, nil
}

func FindingsVerdict(fs []Finding) string {
	if len(fs) == 0 {
		return "inconclusive"
	}
	v := "passed"
	for _, f := range fs {
		if f.Status == "violated" {
			return f.Status
		}
		if f.Status != "passed" {
			v = "inconclusive"
		}
	}
	return v
}
