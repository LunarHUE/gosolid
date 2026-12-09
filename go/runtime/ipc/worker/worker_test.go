//go:build cgo

package worker_test

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/runtime/ipc"
	"github.com/lunarhue/gosolid/go/runtime/ipc/worker"
)

// bundle stands in for dist/ssr.js.
const bundle = `
const routes = {
  "/stream": async () => {
    __hostWrite("<h1>shell</h1>");
    const d = await __goFetch(0, "slow");
    __hostWrite("<p>" + d.msg + "</p>");
  },
  "/denied": async () => {
    const r = await __goFetch(0, "nope").then(() => "resolved", (e) => e.code);
    __hostWrite("nope=" + r);
  },
  "/failing": async () => {
    const r = await __goFetch(0, "fails").then(() => "resolved", (e) => e.code);
    __hostWrite("fails=" + r);
  },
  "/count": () => {
    globalThis.n = (globalThis.n || 0) + 1;
    __hostWrite("n=" + globalThis.n);
  },
  "/throw": () => { throw new Error("window is not defined"); },
  "/hang": async () => { await __goFetch(0, "block"); },
};
globalThis.__render = (req) => {
  const route = routes[req.url.split("?")[0]];
  if (!route) throw new Error("no route " + req.url);
  Promise.resolve(route(req)).then(() => __hostDone(), (e) => __hostDone(e));
};
`

const routesJSON = `{"version":1,"routes":[
  {"id":"stream","path":"/stream","params":[],"module":"s","layouts":[],"meta":{},"data":{"slow":{"capability":"slow"}}},
  {"id":"denied","path":"/denied","params":[],"module":"d","layouts":[],"meta":{},"data":{}},
  {"id":"failing","path":"/failing","params":[],"module":"f","layouts":[],"meta":{},"data":{"fails":{"capability":"fails"}}},
  {"id":"count","path":"/count","params":[],"module":"c","layouts":[],"meta":{},"data":{}},
  {"id":"throw","path":"/throw","params":[],"module":"t","layouts":[],"meta":{},"data":{}},
  {"id":"hang","path":"/hang","params":[],"module":"h","layouts":[],"meta":{},"data":{"block":{"capability":"block"}}}
]}`

// stack is an App rendering through an ipc.Client with a worker.Run on
// the other end of a Unix socket.
type stack struct {
	app     *gosolid.App
	stop    context.CancelFunc
	stopped chan error
}

func startStack(t *testing.T, qcfg quickjs.Config, ccfg ipc.ClientConfig) *stack {
	t.Helper()
	dir, err := os.MkdirTemp("", "worker")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "ssr.sock")
	log := slog.New(slog.DiscardHandler)

	qcfg.Bundle = []byte(bundle)
	l, err := ipc.Listen(t.Context(), sock, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	s := &stack{stop: stop, stopped: make(chan error, 1)}
	go func() {
		s.stopped <- worker.Run(ctx, worker.Config{QuickJS: qcfg, Listeners: []net.Listener{l}, Logger: log})
	}()

	ccfg.Socket = sock
	c, err := ipc.NewClient(ccfg)
	if err != nil {
		t.Fatal(err)
	}
	s.app, err = gosolid.New(
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(routesJSON)}}),
		gosolid.WithRuntime(c),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = c.Close()
		s.shutdown(t)
	})
	return s
}

func (s *stack) shutdown(t *testing.T) {
	t.Helper()
	s.stop()
	select {
	case err, ok := <-s.stopped:
		if ok && err != nil {
			t.Errorf("worker.Run = %v", err)
		}
		if ok {
			close(s.stopped)
		}
	case <-time.After(10 * time.Second):
		t.Error("worker.Run didn't return")
	}
}

// flushRecorder is an httptest.ResponseRecorder that signals its first
// Flush.
type flushRecorder struct {
	*httptest.ResponseRecorder
	mu      sync.Mutex
	once    sync.Once
	flushed chan struct{}
}

func (r *flushRecorder) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.ResponseRecorder.Write(p)
}

func (r *flushRecorder) Flush() {
	r.mu.Lock()
	r.ResponseRecorder.Flush()
	r.mu.Unlock()
	r.once.Do(func() { close(r.flushed) })
}

func get(ctx context.Context, t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequestWithContext(ctx, http.MethodGet, path, http.NoBody))
	return rec
}

// The full path: the App matches the route, the worker's QuickJS streams
// the shell, asks the App for data over the socket, and finishes the page.
func TestEndToEnd(t *testing.T) {
	s := startStack(t, quickjs.Config{PoolSize: 2}, ipc.ClientConfig{})
	rec := &flushRecorder{ResponseRecorder: httptest.NewRecorder(), flushed: make(chan struct{})}
	s.app.Handle("slow", gosolid.NewLoaderNoInput(func(context.Context) (map[string]string, error) {
		select {
		case <-rec.flushed:
			return map[string]string{"msg": "<loaded>"}, nil
		case <-time.After(5 * time.Second):
			return nil, errors.New("shell not streamed before the loader ran")
		}
	}))
	s.app.Handle("fails", gosolid.NewLoaderNoInput(func(context.Context) (int, error) {
		return 0, errors.New("db down")
	}))

	s.app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/stream", http.NoBody))
	if rec.Code != http.StatusOK || rec.Body.String() != "<h1>shell</h1><p><loaded></p>" {
		t.Errorf("stream = %d %q", rec.Code, rec.Body.String())
	}

	if r := get(t.Context(), t, s.app, "/failing"); r.Body.String() != "fails=loader_failed" {
		t.Errorf("failing loader = %q", r.Body.String())
	}
	// JS can't reach data its route doesn't declare.
	if r := get(t.Context(), t, s.app, "/denied"); r.Body.String() != "nope=forbidden" {
		t.Errorf("undeclared data = %q", r.Body.String())
	}
	if r := get(t.Context(), t, s.app, "/throw"); r.Code != http.StatusInternalServerError {
		t.Errorf("throw = %d", r.Code)
	}
	if r := get(t.Context(), t, s.app, "/missing"); r.Code != http.StatusNotFound {
		t.Errorf("missing = %d", r.Code)
	}
}

func TestFreshContextPerRequest(t *testing.T) {
	for _, fresh := range []bool{false, true} {
		s := startStack(t, quickjs.Config{PoolSize: 1, FreshContextPerRequest: fresh}, ipc.ClientConfig{})
		var got []string
		for range 2 {
			got = append(got, get(t.Context(), t, s.app, "/count").Body.String())
		}
		want := "n=1,n=2"
		if fresh {
			want = "n=1,n=1"
		}
		if strings.Join(got, ",") != want {
			t.Errorf("fresh=%v: %v, want %s", fresh, got, want)
		}
	}
}

// A worker whose engines are all busy answers 503 through the App, and a
// canceled request frees its engine for the next one.
func TestBusyAndCancel(t *testing.T) {
	s := startStack(t, quickjs.Config{PoolSize: 1, Limits: quickjs.Limits{PoolAcquireTimeout: 50 * time.Millisecond}}, ipc.ClientConfig{})
	started := make(chan struct{}, 1)
	s.app.Handle("block", gosolid.NewLoaderNoInput(func(ctx context.Context) (bool, error) {
		started <- struct{}{}
		<-ctx.Done()
		return false, ctx.Err()
	}))
	ctx, cancel := context.WithCancel(t.Context())
	hung := make(chan *httptest.ResponseRecorder, 1)
	go func() { hung <- get(ctx, t, s.app, "/hang") }()
	select {
	case <-started:
	case r := <-hung:
		t.Fatalf("/hang = %d %q before its loader ran", r.Code, r.Body.String())
	}

	r := get(t.Context(), t, s.app, "/count")
	if r.Code != http.StatusServiceUnavailable || r.Header().Get("Retry-After") == "" {
		t.Errorf("busy = %d Retry-After %q", r.Code, r.Header().Get("Retry-After"))
	}
	cancel()
	<-hung
	deadline := time.Now().Add(5 * time.Second)
	for {
		r := get(t.Context(), t, s.app, "/count")
		if r.Code == http.StatusOK {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("engine not freed after cancel: %d", r.Code)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestRunErrors(t *testing.T) {
	err := worker.Run(t.Context(), worker.Config{QuickJS: quickjs.Config{Bundle: []byte("syntax error(")}, Socket: "/nonexistent/x.sock", Logger: slog.New(slog.DiscardHandler)})
	if err == nil || !strings.Contains(err.Error(), "load bundle") {
		t.Errorf("bad bundle: %v", err)
	}
	err = worker.Run(t.Context(), worker.Config{QuickJS: quickjs.Config{Bundle: []byte(bundle)}, Logger: slog.New(slog.DiscardHandler)})
	if err == nil || !strings.Contains(err.Error(), "no socket") {
		t.Errorf("no socket: %v", err)
	}
}
