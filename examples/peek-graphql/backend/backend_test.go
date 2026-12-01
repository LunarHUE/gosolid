package backend_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lunarhue/solidgo/examples/peek-graphql/backend"
)

var clock = func() time.Time { return time.Unix(1_700_000_000, 0) }

const machineQuery = `query Machine($id: ID!) { machine(id: $id) { __typename id hostname online cpu alerts { id severity } } }`

// backends returns an InProcessBackend and a RemoteBackend in front of
// another one, so every test runs against both.
func backends(t *testing.T) map[string]backend.Backend {
	t.Helper()
	srv := httptest.NewServer(backend.Handler(backend.NewInProcess(clock)))
	t.Cleanup(srv.Close)
	remote, err := backend.NewRemote(srv.URL+"/graphql", srv.Client())
	if err != nil {
		t.Fatal(err)
	}
	return map[string]backend.Backend{"in-process": backend.NewInProcess(clock), "remote": remote}
}

func TestQueryMachine(t *testing.T) {
	for name, b := range backends(t) {
		t.Run(name, func(t *testing.T) {
			data, err := b.Query(context.Background(), backend.Request{Query: machineQuery, Variables: map[string]any{"id": "m1"}})
			if err != nil {
				t.Fatal(err)
			}
			var got struct {
				Machine struct {
					Typename string `json:"__typename"`
					ID       string `json:"id"`
					Hostname string `json:"hostname"`
					Online   bool   `json:"online"`
					Alerts   []struct{ ID string }
				} `json:"machine"`
			}
			if err := json.Unmarshal(data, &got); err != nil {
				t.Fatal(err)
			}
			m := got.Machine
			if m.Typename != "Machine" || m.ID != "m1" || m.Hostname != "m1.lab.example" || !m.Online || len(m.Alerts) != 2 {
				t.Fatalf("machine = %+v", m)
			}
		})
	}
}

func TestQueryMissingMachineIsNull(t *testing.T) {
	for name, b := range backends(t) {
		t.Run(name, func(t *testing.T) {
			data, err := b.Query(context.Background(), backend.Request{Query: machineQuery, Variables: map[string]any{"id": "nope"}})
			if err != nil {
				t.Fatal(err)
			}
			if string(data) != `{"machine":null}` {
				t.Fatalf("data = %s", data)
			}
		})
	}
}

func TestQueryErrors(t *testing.T) {
	for name, b := range backends(t) {
		t.Run(name, func(t *testing.T) {
			_, err := b.Query(context.Background(), backend.Request{Query: `{ machine(id: "m1") { nope } }`})
			var qe *backend.QueryError
			if !errors.As(err, &qe) || len(qe.Errors) == 0 || !strings.Contains(qe.Error(), "nope") {
				t.Fatalf("err = %v, want a QueryError about the unknown field", err)
			}
		})
	}
}

// Concurrent queries share one schema and one HTTP client; -race checks
// neither keeps state between them.
func TestConcurrentQueries(t *testing.T) {
	for name, b := range backends(t) {
		t.Run(name, func(t *testing.T) {
			var wg sync.WaitGroup
			errs := make(chan error, 16)
			for i := range 16 {
				wg.Go(func() {
					id := []string{"m1", "m2", "m3", "m4"}[i%4]
					_, err := b.Query(context.Background(), backend.Request{Query: machineQuery, Variables: map[string]any{"id": id}})
					errs <- err
				})
			}
			wg.Wait()
			close(errs)
			for err := range errs {
				if err != nil {
					t.Error(err)
				}
			}
		})
	}
}

func TestCPUMoves(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	b := backend.NewInProcess(func() time.Time { return now })
	read := func() string {
		data, err := b.Query(context.Background(), backend.Request{Query: `{ machine(id: "m1") { cpu } }`})
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	before := read()
	now = now.Add(2 * time.Second)
	if after := read(); after == before {
		t.Fatalf("cpu stayed %s two seconds later", after)
	}
}

func TestRemoteUpstreamFailures(t *testing.T) {
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "nope", http.StatusServiceUnavailable)
	}))
	defer down.Close()
	b, err := backend.NewRemote(down.URL, down.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Query(context.Background(), backend.Request{Query: "{ alerts { id } }"}); err == nil || !strings.Contains(err.Error(), "503") {
		t.Fatalf("err = %v, want the upstream's 503", err)
	}

	// The handler doesn't read the body, so its request context isn't
	// canceled when the client gives up; release lets it return.
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	defer slow.Close()
	defer close(release)
	b, err = backend.NewRemote(slow.URL, slow.Client())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := b.Query(ctx, backend.Request{Query: "{ alerts { id } }"}); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err = %v, want the context's deadline", err)
	}
}

func TestNewRemoteRejectsBadURLs(t *testing.T) {
	for _, raw := range []string{"", "127.0.0.1:8081", "ftp://host/graphql", "http:///graphql"} {
		if _, err := backend.NewRemote(raw, nil); err == nil {
			t.Errorf("NewRemote(%q) succeeded", raw)
		}
	}
}

func TestHandler(t *testing.T) {
	h := backend.Handler(backend.NewInProcess(clock))
	for _, tc := range []struct {
		name, method, body string
		status             int
		want               string
	}{
		{"get", http.MethodGet, "", http.StatusMethodNotAllowed, ""},
		{"bad json", http.MethodPost, "{", http.StatusBadRequest, "bad request body"},
		{"query", http.MethodPost, `{"query":"{ alert(id: \"a1\") { message } }"}`, http.StatusOK, `"Disk 95% full"`},
		{"graphql error", http.MethodPost, `{"query":"{ nope }"}`, http.StatusOK, `"errors"`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(tc.method, "/graphql", strings.NewReader(tc.body)))
			if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.want) {
				t.Fatalf("got %d %s, want %d containing %s", rec.Code, rec.Body, tc.status, tc.want)
			}
		})
	}
}
