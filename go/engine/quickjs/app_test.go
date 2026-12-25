//go:build cgo

package quickjs_test

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestErrPoolBusyIsBusy(t *testing.T) {
	var b interface{ Busy() bool }
	if !errors.As(quickjs.ErrPoolBusy, &b) || !b.Busy() {
		t.Error("ErrPoolBusy has no Busy() returning true")
	}
}

// appRoutes declares the data hostileBundle's /slow page loads.
const appRoutes = `{"version":1,"routes":[
  {"id":"slow","path":"/slow","params":[],"module":"s","layouts":[],"meta":{},"data":{"block":{"capability":"block"}}},
  {"id":"count","path":"/count","params":[],"module":"c","layouts":[],"meta":{},"data":{}}
]}`

// TestAppPoolBusy runs the pool through an App built with Factory: while
// the only engine waits on a loader, a second page gets 503.
func TestAppPoolBusy(t *testing.T) {
	cfg := quickjs.Config{PoolSize: 1, Limits: quickjs.Limits{PoolAcquireTimeout: 50 * time.Millisecond}}
	app, err := gosolid.New(
		gosolid.WithDist(fstest.MapFS{"ssr.js": {Data: []byte(hostileBundle)}, "routes.json": {Data: []byte(appRoutes)}}),
		gosolid.WithRuntimeFactory(quickjs.Factory(cfg)),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := app.Close(); err != nil {
			t.Error(err)
		}
	}()
	started, unblock := make(chan struct{}), make(chan struct{})
	app.Handle("block", gosolid.NewLoaderNoInput(func(ctx context.Context) (bool, error) {
		close(started)
		select {
		case <-unblock:
			return true, nil
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}))

	first := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/slow", http.NoBody))
		first <- rec
	}()
	<-started

	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/count", http.NoBody))
	if rec.Code != http.StatusServiceUnavailable || rec.Header().Get("Retry-After") == "" {
		t.Errorf("busy pool: %d, Retry-After %q; want 503 with Retry-After", rec.Code, rec.Header().Get("Retry-After"))
	}

	close(unblock)
	if r := <-first; r.Code != http.StatusOK || r.Body.String() != "slow" {
		t.Errorf("slow page = %d %q", r.Code, r.Body.String())
	}
}

// A page that fails for lack of the data of a loader that redirected is an
// ordinary redirect. An engine that breaks in the same render is still
// reported, though the client gets the redirect.
func TestAppRedirectAndEngineFailure(t *testing.T) {
	const bundle = `
		const pages = {
			uncaught: (e) => { throw e; },
			memory: () => { const a = []; for (;;) a.push(new Array(1e5).fill(1.5)); },
			fetches: () => { for (;;) __goFetch(0, "to"); },
		};
		globalThis.__render = (req) => {
			__goFetch(0, "to").catch(pages[req.url.slice(1)]).then(() => __hostDone(), (e) => __hostDone(e));
		};
	`
	const route = `{"id":"p","path":"/{page}","params":["page"],"module":"p","layouts":[],"meta":{},"data":{"to":{"capability":"to"}}}`
	for page, want := range map[string]string{
		"uncaught": "",
		"memory":   "out of memory",
		"fetches":  quickjs.ErrFetchLimit.Error(),
	} {
		t.Run(page, func(t *testing.T) {
			var logs bytes.Buffer
			var ev gosolid.RequestEvent
			app, err := gosolid.New(
				gosolid.WithDist(fstest.MapFS{"ssr.js": {Data: []byte(bundle)}, "routes.json": {Data: []byte(`{"version":1,"routes":[` + route + `]}`)}}),
				gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{PoolSize: 1, Limits: quickjs.Limits{MemoryLimitBytes: 16 << 20}})),
				gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}),
				gosolid.WithRequestObserver(func(_ context.Context, e gosolid.RequestEvent) { ev = e }),
			)
			if err != nil {
				t.Fatal(err)
			}
			app.Handle("to", gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, gosolid.Redirect("/login") }))
			rec := httptest.NewRecorder()
			app.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/"+page, http.NoBody))
			// Close waits for the pool, which logs from its own goroutines.
			if err := app.Close(); err != nil {
				t.Error(err)
			}
			if rec.Code != http.StatusFound || rec.Header().Get("Location") != "/login" || ev.Redirect != "/login" {
				t.Errorf("got %d %q, event redirect %q", rec.Code, rec.Header().Get("Location"), ev.Redirect)
			}
			if want == "" {
				if ev.Err != nil || strings.Contains(logs.String(), "level=ERROR") {
					t.Errorf("Err = %v, log = %s", ev.Err, logs.String())
				}
				return
			}
			if ev.Err == nil || !strings.Contains(ev.Err.Error(), want) || !strings.Contains(logs.String(), "gosolid: render failed") {
				t.Errorf("Err = %v, want %q, log = %s", ev.Err, want, logs.String())
			}
		})
	}
}
