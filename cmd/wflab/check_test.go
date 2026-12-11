package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/orivstelq/workflow-failure-lab/internal/lab"
)

func TestPrivateManifestAndNoReplacement(t *testing.T) {
	s, _ := lab.Example()
	p := lab.DefaultPolicy(s)
	r, e := lab.RunCampaign(t.Context(), s, p, lab.CampaignOptions{Trials: 2, Shrink: 16})
	if e != nil {
		t.Fatal(e)
	}
	d := filepath.Join(t.TempDir(), "evidence")
	if e = writeBundle(d, s, p, r); e != nil {
		t.Fatal(e)
	}
	m := map[string]string{}
	b, e := os.ReadFile(filepath.Join(d, "manifest.json"))
	if e != nil || json.Unmarshal(b, &m) != nil || len(m) != 5 {
		t.Fatal(e, m)
	}
	for n, h := range m {
		path := filepath.Join(d, n)
		info, e := os.Stat(path)
		if e != nil || info.Mode().Perm()&0077 != 0 {
			t.Fatal(e, info)
		}
		raw, e := os.ReadFile(path)
		if e != nil || fmt.Sprintf("%x", sha256.Sum256(raw)) != h {
			t.Fatal(n, e)
		}
	}
	if e = writeBundle(d, s, p, r); e == nil {
		t.Fatal("existing output reused")
	}
}
