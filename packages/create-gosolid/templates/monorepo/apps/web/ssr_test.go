package webui

import (
	"context"
	"io/fs"
	"log/slog"
	"runtime"
	"testing"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/gosolid/gosolidtest"
)

// stubBackend answers the loaders without the API.
type stubBackend struct{}

func (stubBackend) Site(context.Context) (Site, error) {
	return Site{Name: "gosolid-app", GoVersion: runtime.Version()}, nil
}

func TestSSRSmoke(t *testing.T) {
	if _, err := fs.Stat(dist, "dist/ssr.js"); err != nil {
		t.Skip("dist/ssr.js not built yet; run `vite build && go test ./...`")
	}
	factory := quickjs.Factory(quickjs.Config{PoolSize: 1})
	gosolidtest.Boot(t, dist, factory)

	rec := gosolidtest.NewRecorder()
	app, err := New(stubBackend{},
		gosolid.WithRuntimeFactory(factory),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
		rec.Option(),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = app.Close() }()

	paths, err := gosolidtest.StaticPaths(dist)
	if err != nil {
		t.Fatal(err)
	}
	rec.SSR(t, app, paths...)
}
