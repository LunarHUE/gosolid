package main

import (
	"io/fs"
	"log/slog"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/gosolid/gosolidtest"
)

func TestSSRSmoke(t *testing.T) {
	if _, err := fs.Stat(dist, "dist/ssr.js"); err != nil {
		t.Skip("dist/ssr.js not built yet; run `vite build && go test ./...`")
	}
	factory := quickjs.Factory(quickjs.Config{PoolSize: 1})
	gosolidtest.Boot(t, dist, factory)

	rec := gosolidtest.NewRecorder()
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithRuntimeFactory(factory),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
		rec.Option(),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = app.Close() }()
	register(app, 10*time.Millisecond)

	paths, err := gosolidtest.StaticPaths(dist)
	if err != nil {
		t.Fatal(err)
	}
	rec.SSR(t, app, paths...)
}
