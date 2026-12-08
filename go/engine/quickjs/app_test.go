//go:build cgo

package quickjs_test

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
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
