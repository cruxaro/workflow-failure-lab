package lab

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"time"
)

const (
	Running    = "running"
	Succeeded  = "succeeded"
	Failed     = "failed"
	Incomplete = "incomplete"
)

type Event struct {
	Seq     int    `json:"seq"`
	TimeMS  int64  `json:"timeMs"`
	Source  string `json:"source"`
	Kind    string `json:"kind"`
	Step    string `json:"step,omitempty"`
	Attempt int    `json:"attempt,omitempty"`
	Token   string `json:"token,omitempty"`
	Worker  int    `json:"worker,omitempty"`
	Receipt int    `json:"receipt,omitempty"`
	Message string `json:"message,omitempty"`
}

type Receipt struct {
	Seq     int             `json:"seq"`
	TimeMS  int64           `json:"timeMs"`
	Step    string          `json:"step"`
	Attempt int             `json:"attempt"`
	Token   string          `json:"token"`
	Key     string          `json:"key"`
	Action  string          `json:"action"`
	Target  string          `json:"target"`
	Policy  string          `json:"policy"`
	Payload json.RawMessage `json:"payload"`
	Result  json.RawMessage `json:"result"`
}

type Outcome struct {
	Status  string `json:"status"`
	TimeMS  int64  `json:"timeMs"`
	Message string `json:"message,omitempty"`
}

type Recording struct {
	Version  int       `json:"version"`
	Engine   string    `json:"engine"`
	Scenario Scenario  `json:"scenario"`
	Outcome  Outcome   `json:"outcome"`
	Events   []Event   `json:"events"`
	Receipts []Receipt `json:"receipts"`
}

const EngineVersion = "wflab-scheduler-v1"

type RunSummary struct {
	ID         string     `json:"id"`
	ScenarioID string     `json:"scenarioId,omitempty"`
	Name       string     `json:"name"`
	Started    time.Time  `json:"started"`
	Finished   *time.Time `json:"finished,omitempty"`
	Outcome    Outcome    `json:"outcome"`
	Attempts   int        `json:"attempts"`
}

type RunDetail struct {
	RunSummary
	Recording Recording `json:"recording"`
}

type SavedScenario struct {
	ID       string    `json:"id"`
	Revision int       `json:"revision"`
	Updated  time.Time `json:"updated"`
	Scenario Scenario  `json:"scenario"`
}

type Difference struct {
	Path  string `json:"path"`
	Left  any    `json:"left"`
	Right any    `json:"right"`
}

type StepAttempts struct {
	Step  string `json:"step"`
	Left  int    `json:"left"`
	Right int    `json:"right"`
}

type Comparison struct {
	Left                 RunSummary     `json:"left"`
	Right                RunSummary     `json:"right"`
	Settings             []Difference   `json:"settings"`
	Attempts             []StepAttempts `json:"attempts"`
	LeftReceipts         []Receipt      `json:"leftReceipts"`
	RightReceipts        []Receipt      `json:"rightReceipts"`
	FirstTraceDifference *Difference    `json:"firstTraceDifference"`
}

func sortedKeys[V any](m map[string]V) []string {
	return slices.Sorted(maps.Keys(m))
}

func equalJSON(a, b any) bool {
	left, _ := json.Marshal(a)
	right, _ := json.Marshal(b)
	return bytes.Equal(left, right)
}

func Compare(left, right RunDetail) Comparison {
	l, r := left.Recording, right.Recording
	c := Comparison{
		Left: left.RunSummary, Right: right.RunSummary,
		Settings: []Difference{}, Attempts: []StepAttempts{},
		LeftReceipts: l.Receipts, RightReceipts: r.Receipts,
		FirstTraceDifference: firstEvidenceDifference(l, r, false),
	}
	diffSettings("scenario", jsonTree(l.Scenario), jsonTree(r.Scenario), &c.Settings)
	attempts := map[string]StepAttempts{}
	for _, s := range append(slices.Clone(l.Scenario.Steps), r.Scenario.Steps...) {
		attempts[s.ID] = StepAttempts{Step: s.ID}
	}
	for _, event := range l.Events {
		if event.Kind == "attempt_started" {
			count := attempts[event.Step]
			count.Left++
			attempts[event.Step] = count
		}
	}
	for _, event := range r.Events {
		if event.Kind == "attempt_started" {
			count := attempts[event.Step]
			count.Right++
			attempts[event.Step] = count
		}
	}
	for _, id := range sortedKeys(attempts) {
		c.Attempts = append(c.Attempts, attempts[id])
	}
	return c
}

func jsonTree(value any) any {
	b, _ := json.Marshal(value)
	var out any
	_ = Decode(b, &out, MaxRecording)
	return out
}

func diffSettings(path string, left, right any, changes *[]Difference) {
	if equalJSON(left, right) {
		return
	}
	lm, lok := left.(map[string]any)
	rm, rok := right.(map[string]any)
	if lok && rok {
		keys := maps.Clone(lm)
		maps.Copy(keys, rm)
		for _, k := range sortedKeys(keys) {
			lv, le := lm[k]
			rv, re := rm[k]
			field := path + "." + k
			if le != re && lv == nil && rv == nil {
				*changes = append(*changes, Difference{field, lv, rv})
				continue
			}
			diffSettings(field, lv, rv, changes)
		}
		return
	}
	ls, lok := left.([]any)
	rs, rok := right.([]any)
	if lok && rok {
		for i := 0; i < max(len(ls), len(rs)); i++ {
			var lv, rv any
			if i < len(ls) {
				lv = ls[i]
			}
			if i < len(rs) {
				rv = rs[i]
			}
			field := fmt.Sprintf("%s[%d]", path, i)
			if i >= len(ls) || i >= len(rs) {
				*changes = append(*changes, Difference{field, lv, rv})
				continue
			}
			diffSettings(field, lv, rv, changes)
		}
		return
	}
	*changes = append(*changes, Difference{path, left, right})
}

func sortRuns(out []RunSummary) {
	slices.SortFunc(out, func(a, b RunSummary) int {
		if order := b.Started.Compare(a.Started); order != 0 {
			return order
		}
		if a.ID < b.ID {
			return -1
		}
		if a.ID > b.ID {
			return 1
		}
		return 0
	})
}
