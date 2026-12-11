package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/orivstelq/workflow-failure-lab/internal/lab"
)

func TestLoopbackRequestProtection(t *testing.T) {
	store, err := lab.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	host := "127.0.0.1:8765"
	app := New(store, host)
	session := httptest.NewRecorder()
	app.ServeHTTP(session, httptest.NewRequest("GET", "http://"+host+"/api/session", nil))
	var credentials struct {
		Token string `json:"token"`
	}
	if session.Code != http.StatusOK || lab.Decode(session.Body.Bytes(), &credentials, 1024) != nil || credentials.Token == "" {
		t.Fatalf("could not read local session: %d", session.Code)
	}
	for _, test := range []struct {
		name, method, host, origin, fetchSite, token, media string
		code                                                int
	}{
		{"read local", "GET", host, "", "same-origin", "", "", 200},
		{"foreign host", "GET", "example.org:8765", "", "", "", "", 403},
		{"foreign origin", "GET", host, "https://example.org", "", "", "", 403},
		{"cross site read", "GET", host, "", "cross-site", "", "", 403},
		{"no token", "POST", host, "http://" + host, "", "", "application/json", 403},
		{"no origin", "POST", host, "", "", credentials.Token, "application/json", 403},
		{"valid token with foreign origin", "POST", host, "https://example.org", "", credentials.Token, "application/json", 403},
		{"no json", "POST", host, "http://" + host, "", credentials.Token, "text/plain", 415},
		{"get stays read only", "GET", host, "http://" + host, "", credentials.Token, "application/json", 200},
		{"valid local json", "POST", host, "http://" + host, "", credentials.Token, "application/json", 422},
	} {
		t.Run(test.name, func(t *testing.T) {
			req := httptest.NewRequest(test.method, "http://"+test.host+"/api/scenarios", strings.NewReader("{}"))
			req.Header.Set("Origin", test.origin)
			req.Header.Set("Sec-Fetch-Site", test.fetchSite)
			req.Header.Set("X-WFLab-Token", test.token)
			req.Header.Set("Content-Type", test.media)
			res := httptest.NewRecorder()
			app.ServeHTTP(res, req)
			if res.Code != test.code {
				t.Fatalf("status %d, wanted %d; %s", res.Code, test.code, res.Body.String())
			}
			if res.Header().Get("Content-Security-Policy") == "" || res.Header().Get("Cache-Control") != "no-store" {
				t.Fatal("missing security headers")
			}
		})
	}
	req := httptest.NewRequest("POST", "http://"+host+"/api/scenarios", strings.NewReader(strings.Repeat(" ", 70<<10)))
	req.Header.Set("Origin", "http://"+host)
	req.Header.Set("X-WFLab-Token", credentials.Token)
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	app.ServeHTTP(res, req)
	if res.Code != 413 {
		t.Fatalf("oversized body: code %d", res.Code)
	}
}

func TestRunAndReplayShareExecutionCapacity(t *testing.T) {
	slots := make(chan struct{}, 4)
	entered := make(chan struct{}, cap(slots))
	release := make(chan struct{})
	finished := make(chan struct{}, cap(slots))
	run := limitExecutions(slots, func(w http.ResponseWriter, _ *http.Request) {
		entered <- struct{}{}
		<-release
		http.Error(w, "synthetic failure", http.StatusBadRequest)
	})
	replay := limitExecutions(slots, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) })
	for range cap(slots) {
		go func() {
			run(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/runs", nil))
			finished <- struct{}{}
		}()
	}
	for range cap(slots) {
		<-entered
	}
	res := httptest.NewRecorder()
	replay(res, httptest.NewRequest("POST", "/api/replay", nil))
	close(release)
	for range cap(slots) {
		<-finished
	}
	var body problem
	if res.Code != http.StatusTooManyRequests || lab.Decode(res.Body.Bytes(), &body, 1024) != nil || body.Error == "" {
		t.Fatalf("capacity response %d: %s", res.Code, res.Body)
	}
	res = httptest.NewRecorder()
	replay(res, httptest.NewRequest("POST", "/api/replay", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("slot not released after handler error: %d", res.Code)
	}
}
