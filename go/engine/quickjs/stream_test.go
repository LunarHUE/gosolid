package quickjs_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// flushRecorder is an io.Writer and http.Flusher. It keeps what was
// written, and what had been flushed, and closes flushed on the first
// Flush. Loader goroutines read it, hence the mutex.
type flushRecorder struct {
	mu      sync.Mutex
	buf     strings.Builder
	flushes []string // the full output at each Flush
	once    sync.Once
	flushed chan struct{}
}

func newFlushRecorder() *flushRecorder { return &flushRecorder{flushed: make(chan struct{})} }

func (r *flushRecorder) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.buf.Write(p)
}

func (r *flushRecorder) Flush() {
	r.mu.Lock()
	r.flushes = append(r.flushes, r.buf.String())
	r.mu.Unlock()
	r.once.Do(func() { close(r.flushed) })
}

func (r *flushRecorder) snapshot() (string, []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.buf.String(), append([]string(nil), r.flushes...)
}

// The shell must reach the client while a slow loader is still running.
// The slow loader doesn't return until the first Flush, so if Render
// buffered output this test would time out instead.
func TestShellFlushesBeforeSlowLoader(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{PoolSize: 1})
	out := newFlushRecorder()
	var atSlow string
	loader := func(ctx context.Context, name string, _ json.RawMessage) (any, error) {
		switch name {
		case "fast":
			return map[string]int{"n": 1}, nil
		case "slow":
			select {
			case <-out.flushed:
			case <-time.After(5 * time.Second):
				return nil, errors.New("shell was never flushed")
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			atSlow, _ = out.snapshot()
			return map[string]int{"n": 2}, nil
		}
		return nil, gosolid.ErrUnknownCapability
	}
	if err := rt.Render(context.Background(), req("/"), loader, out); err != nil {
		t.Fatal(err)
	}
	html, flushes := out.snapshot()
	if want := "<html><body><h1>shell</h1><p>fast:1</p><p>slow:2</p></body></html>"; html != want {
		t.Fatalf("html = %q\nwant %q", html, want)
	}
	if len(flushes) != 3 {
		t.Fatalf("got %d flushes, want one per chunk: %q", len(flushes), flushes)
	}
	if flushes[0] != "<html><body><h1>shell</h1>" {
		t.Errorf("first flush = %q, want only the shell", flushes[0])
	}
	if !strings.HasPrefix(atSlow, "<html><body><h1>shell</h1>") || strings.Contains(atSlow, "slow:") {
		t.Errorf("output when the slow loader returned = %q", atSlow)
	}
}

// Loaders finish in the reverse of the order JS started them; each promise
// settles as its own goroutine finishes, with its own input.
func TestParallelLoadersSettleOutOfOrder(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	delay := map[string]time.Duration{"a": 60 * time.Millisecond, "b": 30 * time.Millisecond, "c": 0}
	var running, maxRunning atomic.Int32
	loader := func(ctx context.Context, name string, input json.RawMessage) (any, error) {
		n := running.Add(1)
		defer running.Add(-1)
		for {
			m := maxRunning.Load()
			if n <= m || maxRunning.CompareAndSwap(m, n) {
				break
			}
		}
		select {
		case <-time.After(delay[name]):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		return input, nil
	}
	start := time.Now()
	got := render(t, rt, "/parallel", loader)
	if want := "order=c,b,a all=a,b,c"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
	if maxRunning.Load() < 2 {
		t.Errorf("loaders ran one at a time (max %d at once)", maxRunning.Load())
	}
	if el := time.Since(start); el > 85*time.Millisecond {
		t.Logf("render took %v; loaders may not overlap", el)
	}
}

func TestTimerOrdering(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	if got, want := render(t, rt, "/timers", noLoader), "micro,t0:xy,imm,t20"; got != want {
		t.Errorf("got %q, want %q", got, want)
	}
}

// Loader data with markup and line separators must not break out of the
// hydration <script>, and must still reach JS unchanged.
func TestHydrationPayloadEscaping(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	loader := func(context.Context, string, json.RawMessage) (any, error) {
		return map[string]string{
			"html": "</script><img src=x onerror=alert(1)>",
			"ls":   "a\u2028b\u2029c",
		}, nil
	}
	got := render(t, rt, "/xss", loader)
	script, rest, ok := strings.Cut(got, "</script>")
	if !ok {
		t.Fatalf("no closing </script>: %q", got)
	}
	for _, bad := range []string{"</", "<img", ">", "&", "\u2028", "\u2029"} {
		if strings.Contains(strings.TrimPrefix(script, "<script>"), bad) {
			t.Errorf("script body contains %q: %q", bad, script)
		}
	}
	for _, want := range []string{`\u003c/script\u003e\u003cimg`, `a\u2028b\u2029c`} {
		if !strings.Contains(script, want) {
			t.Errorf("script body lacks %q: %q", want, script)
		}
	}
	if rest != "<p>roundtrip:true</p>" {
		t.Errorf("after the script: %q", rest)
	}
}

// A capability outside the allowlist rejects at once with "forbidden" and
// never reaches the loader, and the render goes on.
func TestGoFetchGate(t *testing.T) {
	cases := []struct {
		name string
		cfg  quickjs.Config
		ctx  func(context.Context) context.Context
	}{
		{"config", quickjs.Config{AllowedCapabilities: []string{"fast"}}, func(c context.Context) context.Context { return c }},
		{"per request", quickjs.Config{}, func(c context.Context) context.Context {
			return quickjs.WithAllowedCapabilities(c, "fast")
		}},
		{"intersection", quickjs.Config{AllowedCapabilities: []string{"fast"}}, func(c context.Context) context.Context {
			return quickjs.WithAllowedCapabilities(c, "fast", "secret")
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rt := newRuntime(t, tc.cfg)
			var called []string
			var mu sync.Mutex
			loader := func(_ context.Context, name string, _ json.RawMessage) (any, error) {
				mu.Lock()
				called = append(called, name)
				mu.Unlock()
				return map[string]int{"n": 7}, nil
			}
			ctx, cancel := context.WithTimeout(tc.ctx(context.Background()), 5*time.Second)
			defer cancel()
			var b strings.Builder
			if err := rt.Render(ctx, req("/gate"), loader, &b); err != nil {
				t.Fatal(err)
			}
			if got := b.String(); got != "secret=forbidden fast=7" {
				t.Errorf("got %q", got)
			}
			if len(called) != 1 || called[0] != "fast" {
				t.Errorf("loader called for %q", called)
			}
		})
	}

	// No allowlist anywhere: every name reaches the loader.
	rt := newRuntime(t, quickjs.Config{})
	if got := render(t, rt, "/gate", func(context.Context, string, json.RawMessage) (any, error) {
		return map[string]int{"n": 1}, nil
	}); got != "secret=resolved fast=1" {
		t.Errorf("no allowlist: got %q", got)
	}
	// An empty per-request list allows nothing.
	var b strings.Builder
	ctx := quickjs.WithAllowedCapabilities(context.Background())
	if err := rt.Render(ctx, req("/gate"), noLoader, &b); err == nil {
		t.Errorf("empty allowlist: want the fast fetch to fail the render, got %q", b.String())
	}
}

// Loader errors reach JS only as a safe code; the Go message stays out of
// the page.
func TestLoaderErrorCodes(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	for err, want := range map[error]string{
		errors.New("db password is hunter2"): "fail=loader_failed/loader_failed",
		gosolid.ErrUnknownCapability:         "fail=not_found/not_found",
		context.DeadlineExceeded:             "fail=timeout/timeout",
	} {
		got := render(t, rt, "/loader-error", func(context.Context, string, json.RawMessage) (any, error) {
			return nil, err
		})
		if got != want {
			t.Errorf("loader error %v: got %q, want %q", err, got, want)
		}
	}
	got := render(t, rt, "/loader-error", func(context.Context, string, json.RawMessage) (any, error) {
		panic("loader bug")
	})
	if got != "fail=loader_failed/loader_failed" {
		t.Errorf("panicking loader: got %q", got)
	}
	got = render(t, rt, "/loader-error", func(context.Context, string, json.RawMessage) (any, error) {
		return func() {}, nil // not JSON-encodable
	})
	if got != "fail=loader_failed/loader_failed" {
		t.Errorf("unencodable result: got %q", got)
	}
}

// count renders /count, whose global counter shows whether the engine is
// the one the last render used.
func count(t *testing.T, rt *quickjs.Runtime) string {
	t.Helper()
	return render(t, rt, "/count", noLoader)
}

func TestRenderErrorsDiscardEngine(t *testing.T) {
	cases := []struct {
		url, want string
		is        error
	}{
		{"/throw", "sync boom", nil},
		{"/done-error", "async boom", nil},
		{"/stall", "", quickjs.ErrStalled},
		{"/missing", "no route", nil},
	}
	for _, tc := range cases {
		t.Run(tc.url, func(t *testing.T) {
			rt := newRuntime(t, quickjs.Config{PoolSize: 1})
			if got := count(t, rt); got != "n=1" {
				t.Fatalf("first render: %q", got)
			}
			if got := count(t, rt); got != "n=2" {
				t.Fatalf("healthy engine wasn't reused: %q", got)
			}
			err := rt.Render(context.Background(), req(tc.url), noLoader, io.Discard)
			if err == nil {
				t.Fatal("want error")
			}
			if tc.is != nil && !errors.Is(err, tc.is) {
				t.Errorf("err = %v, want %v", err, tc.is)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Errorf("err = %v, want it to mention %q", err, tc.want)
			}
			if got := count(t, rt); got != "n=1" {
				t.Errorf("render after the error ran on the old engine: %q", got)
			}
		})
	}
}

type failWriter struct{}

func (failWriter) Write([]byte) (int, error) { return 0, errors.New("client gone") }

// A failed write fails the render. The write happens after the JS is done
// with the engine, so the engine itself may go back to the pool.
func TestWriteErrorFailsRender(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{PoolSize: 1})
	count(t, rt)
	err := rt.Render(context.Background(), req("/count"), noLoader, failWriter{})
	if err == nil || !strings.Contains(err.Error(), "client gone") {
		t.Fatalf("err = %v", err)
	}
	if got := count(t, rt); got != "n=1" && got != "n=3" {
		t.Errorf("after write error: %q", got)
	}
}

// stallWriter blocks every write until release is closed, like a client
// that stopped reading.
type stallWriter struct {
	entered chan struct{}
	release chan struct{}
	once    sync.Once
	mu      sync.Mutex
	b       strings.Builder
}

func (w *stallWriter) Write(p []byte) (int, error) {
	w.once.Do(func() { close(w.entered) })
	<-w.release
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

// A client that reads nothing doesn't hold the engine: it serves other
// renders while the stalled response waits, well past RenderTimeout.
func TestSlowClientReleasesEngine(t *testing.T) {
	const timeout = 100 * time.Millisecond
	rt := newRuntime(t, quickjs.Config{PoolSize: 1, Limits: quickjs.Limits{
		RenderTimeout:      timeout,
		PoolAcquireTimeout: 500 * time.Millisecond,
	}})
	count(t, rt)
	w := &stallWriter{entered: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- rt.Render(context.Background(), req("/count"), noLoader, w) }()
	<-w.entered
	time.Sleep(3 * timeout)
	if got := count(t, rt); got != "n=3" {
		t.Errorf("render beside the stalled one = %q, want n=3 on the same engine", got)
	}
	select {
	case err := <-done:
		t.Fatalf("Render returned %v before its writes finished", err)
	default:
	}
	close(w.release)
	if err := <-done; err != nil {
		t.Fatalf("stalled render: %v", err)
	}
	if got := w.b.String(); got != "n=2" {
		t.Errorf("stalled render wrote %q", got)
	}
}

// deadlineWriter records the write deadlines it is given.
type deadlineWriter struct {
	deadlines   []time.Time
	unsupported bool
	b           strings.Builder
}

func (w *deadlineWriter) Write(p []byte) (int, error) { return w.b.Write(p) }

func (w *deadlineWriter) SetWriteDeadline(t time.Time) error {
	w.deadlines = append(w.deadlines, t)
	if w.unsupported {
		return fmt.Errorf("no deadlines here: %w", http.ErrNotSupported)
	}
	return nil
}

// Every write gets a fresh deadline, and the last call clears it so no
// stale deadline is left on the connection.
func TestWriteDeadlines(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	w := &deadlineWriter{}
	if err := rt.Render(context.Background(), req("/two-chunks"), noLoader, w); err != nil {
		t.Fatal(err)
	}
	if got := w.b.String(); got != "<p>a</p><p>b</p>" {
		t.Errorf("wrote %q", got)
	}
	n := len(w.deadlines)
	if n < 2 {
		t.Fatalf("deadlines = %v, want one per write and a clear", w.deadlines)
	}
	for _, d := range w.deadlines[:n-1] {
		if d.IsZero() {
			t.Errorf("a write got no deadline: %v", w.deadlines)
		}
	}
	if !w.deadlines[n-1].IsZero() {
		t.Errorf("last deadline %v, want it cleared", w.deadlines[n-1])
	}
}

// A writer that can't take deadlines is asked once and still gets the page.
func TestWriteDeadlinesNotSupported(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	w := &deadlineWriter{unsupported: true}
	if err := rt.Render(context.Background(), req("/two-chunks"), noLoader, w); err != nil {
		t.Fatal(err)
	}
	if got := w.b.String(); got != "<p>a</p><p>b</p>" {
		t.Errorf("wrote %q", got)
	}
	if len(w.deadlines) != 1 {
		t.Errorf("SetWriteDeadline called %d times, want 1", len(w.deadlines))
	}
}

// Ending ctx stops the render whether it waits on a loader or spins in JS,
// and the next render gets a fresh engine.
func TestCancelDiscardsEngine(t *testing.T) {
	for _, url := range []string{"/hang", "/spin"} {
		t.Run(url, func(t *testing.T) {
			rt := newRuntime(t, quickjs.Config{PoolSize: 1})
			count(t, rt)
			loaderDone := make(chan struct{})
			loader := func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
				defer close(loaderDone)
				<-ctx.Done()
				return nil, ctx.Err()
			}
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
			defer cancel()
			start := time.Now()
			err := rt.Render(ctx, req(url), loader, io.Discard)
			if !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("err = %v, want deadline exceeded", err)
			}
			if el := time.Since(start); el > time.Second {
				t.Errorf("Render returned %v after the deadline", el)
			}
			if url == "/hang" {
				select {
				case <-loaderDone:
				case <-time.After(time.Second):
					t.Error("loader context wasn't canceled")
				}
			}
			if got := count(t, rt); got != "n=1" {
				t.Errorf("render after cancel: %q", got)
			}
		})
	}
}

// JS console output carries source=ssr, so the dev log shows it under the
// ssr badge instead of go.
func TestConsoleTagsSSRSource(t *testing.T) {
	var buf bytes.Buffer
	rt := newRuntime(t, quickjs.Config{Logger: slog.New(slog.NewJSONHandler(&buf, nil))})
	render(t, rt, "/console", noLoader)
	var rec map[string]any
	if err := json.Unmarshal(buf.Bytes(), &rec); err != nil {
		t.Fatalf("log = %q: %v", buf.String(), err)
	}
	if rec["source"] != "ssr" || rec["msg"] != "js console" || rec["level"] != "WARN" || rec["message"] != `careful {"a":1}` {
		t.Errorf("record = %v", rec)
	}

	t.Setenv("GOSOLID_LOG_FORMAT", "")
	buf.Reset()
	rt = newRuntime(t, quickjs.Config{Logger: slog.New(gosolid.NewDevHandler(&buf, gosolid.DevLogOptions{Color: gosolid.ColorNever}))})
	render(t, rt, "/console", noLoader)
	if got, want := buf.String(), "  ssr   WARN  careful {\"a\":1}\n"; got != want {
		t.Errorf("dev log = %q, want %q", got, want)
	}
}
