//go:build cgo

package quickjs_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// syncBuffer is a log sink that loader goroutines may outlive a render with.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// loaderApp is an App whose page / waits for the loader and renders "ok"
// whether or not it failed. Its engine logs to logs, which gets every level.
func loaderApp(t *testing.T, timeout time.Duration, loader func(context.Context) (int, error), observe func(gosolid.RequestEvent)) (app *gosolid.App, logs *syncBuffer) {
	t.Helper()
	logs = &syncBuffer{}
	handler := slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})
	app, err := gosolid.New(
		gosolid.WithDist(fstest.MapFS{
			"ssr.js": {Data: []byte(`globalThis.__render = () => {
				__goFetch(0, "d0").catch(() => {}).then(() => { __hostWrite("ok"); __hostDone(); });
			};`)},
			"routes.json": {Data: []byte(`{"version":1,"routes":[{"id":"p","path":"/","params":[],"module":"p","layouts":[],"meta":{},"data":{"d0":{"capability":"load"}}}]}`)},
		}),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{
			PoolSize: 1, Logger: slog.New(handler), Limits: quickjs.Limits{RenderTimeout: timeout},
		})),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: handler}),
		gosolid.WithRequestObserver(func(_ context.Context, ev gosolid.RequestEvent) { observe(ev) }),
	)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := app.Close(); err != nil {
			t.Error(err)
		}
	})
	app.Handle("load", gosolid.NewLoaderNoInput(loader))
	return app, logs
}

// SSR logs a failed loader at the level and with the code /_data does.
func TestAppLoaderLogMatchesData(t *testing.T) {
	for _, tt := range []struct {
		name   string
		err    error
		status int
		want   string
	}{
		{"not found", fmt.Errorf("item 7: %w", gosolid.ErrNotFound), 404, "level=WARN code=not_found"},
		{"forbidden", gosolid.Status(http.StatusForbidden), 403, "level=WARN code=forbidden"},
		{"plain", errors.New("boom"), 500, "level=ERROR code=loader_failed"},
		{"oversized input", fmt.Errorf("%w: %w", gosolid.ErrBadInput, gosolid.ErrBodyTooLarge), 413, "level=WARN code=loader_failed"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var ev gosolid.RequestEvent
			app, logs := loaderApp(t, 0, func(context.Context) (int, error) { return 0, tt.err }, func(e gosolid.RequestEvent) { ev = e })
			for target, msg := range map[string]string{"/": "quickjs: loader failed", "/_data?path=/": "gosolid: /_data loader failed"} {
				rec := httptest.NewRecorder()
				app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody))
				if target == "/" && rec.Code != tt.status {
					t.Errorf("status = %d, want %d", rec.Code, tt.status)
				}
				if got := logged(logs, msg); got != tt.want {
					t.Errorf("%s logged %q, want %q", target, got, tt.want)
				}
				if len(ev.Loaders) != 1 || !strings.HasSuffix(tt.want, "code="+string(ev.Loaders[0].ErrCode)) {
					t.Errorf("%s: loaders = %+v, want %s", target, ev.Loaders, tt.want)
				}
			}
		})
	}
}

// logged returns the level and code of the first record with msg.
func logged(logs *syncBuffer, msg string) string {
	for line := range strings.Lines(logs.String()) {
		if !strings.Contains(line, "msg="+fmt.Sprintf("%q", msg)) {
			continue
		}
		var out []string
		for _, f := range strings.Fields(line) {
			if strings.HasPrefix(f, "level=") || strings.HasPrefix(f, "code=") {
				out = append(out, f)
			}
		}
		return strings.Join(out, " ")
	}
	return ""
}

// A client that leaves during the render makes no ERROR, whatever its loader
// returns then.
func TestAppClientLeavesDuringLoader(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	returned := make(chan struct{})
	var ev gosolid.RequestEvent
	app, logs := loaderApp(t, 0, func(ctx context.Context) (int, error) {
		defer close(returned)
		cancel()
		<-ctx.Done()
		return 0, errors.New("driver: query interrupted")
	}, func(e gosolid.RequestEvent) { ev = e })
	app.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody))
	<-returned
	for deadline := time.Now().Add(5 * time.Second); logged(logs, "quickjs: loader failed") == ""; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("no loader record:\n%s", logs)
		}
	}
	if ev.Status != http.StatusOK || !ev.Aborted || ev.Err != nil {
		t.Errorf("event = %d aborted=%v %v", ev.Status, ev.Aborted, ev.Err)
	}
	if strings.Contains(logs.String(), "level=ERROR") {
		t.Errorf("log = %s", logs)
	}
}

// A render timeout is an ERROR of the page and not of the loader.
func TestAppRenderTimeout(t *testing.T) {
	var ev gosolid.RequestEvent
	app, logs := loaderApp(t, 20*time.Millisecond, func(ctx context.Context) (int, error) {
		<-ctx.Done()
		return 0, errors.New("driver: query interrupted")
	}, func(e gosolid.RequestEvent) { ev = e })
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", http.NoBody))
	if rec.Code != http.StatusInternalServerError || !errors.Is(ev.Err, quickjs.ErrRenderTimeout) || ev.Aborted {
		t.Errorf("status %d, event = %+v", rec.Code, ev)
	}
	if got := logs.String(); !strings.Contains(got, `level=ERROR msg="gosolid: render failed"`) || strings.Contains(got, "code=loader_failed") {
		t.Errorf("log = %s", got)
	}
}
