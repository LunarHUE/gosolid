package gosolidtest_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
	"github.com/lunarhue/gosolid/go/gosolid/gosolidtest"
)

type stubRuntime struct {
	html string
	err  error
}

func (s stubRuntime) Render(_ context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
	if s.err != nil {
		return s.err
	}
	_, err := io.WriteString(out, s.html)
	return err
}

func (stubRuntime) Close() error { return nil }

func TestStaticPaths(t *testing.T) {
	dist := fstest.MapFS{
		"dist/routes.json": {Data: []byte(`{
			"version": 1,
			"routes": [
				{"id": "/", "path": "/", "params": [], "module": "p.tsx", "layouts": [], "meta": {}, "data": {}},
				{"id": "/about", "path": "/about", "params": [], "module": "a.tsx", "layouts": [], "meta": {}, "data": {}},
				{"id": "/items/[id]", "path": "/items/{id}", "params": ["id"], "module": "i.tsx", "layouts": [], "meta": {}, "data": {}},
				{"id": "not-found", "path": "/", "params": [], "module": "nf.tsx", "layouts": [], "meta": {}, "data": {}}
			]
		}`)},
	}
	got, err := gosolidtest.StaticPaths(dist)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"/", "/about"}
	if !slices.Equal(got, want) {
		t.Fatalf("StaticPaths = %v, want %v", got, want)
	}
}

func TestBootAndSSR(t *testing.T) {
	dist := fstest.MapFS{
		"routes.json": {Data: []byte(`{
			"version": 1,
			"routes": [
				{"id": "/", "path": "/", "params": [], "module": "p.tsx", "layouts": [], "meta": {}, "data": {}}
			]
		}`)},
		"ssr.js": {Data: []byte(`// bundle`)},
	}

	var booted []byte
	factory := func(cfg gosolid.RuntimeConfig) (gosolid.Runtime, error) {
		booted = cfg.Bundle
		return stubRuntime{html: "<!doctype html><html><body>ok</body></html>"}, nil
	}
	gosolidtest.Boot(t, dist, factory)
	if string(booted) != "// bundle" {
		t.Fatalf("Boot passed %q", booted)
	}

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

	rec.SSR(t, app, "/")

	// Verify Recorder catches render failures cleanly via a fake TB.
	failRec := gosolidtest.NewRecorder()
	failApp, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithRuntime(stubRuntime{err: errors.New("quickjs: ReferenceError: window is not defined\n    at Chart (ssr.js:4:2)")}),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
		failRec.Option(),
	)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = failApp.Close() }()

	mockT := &recordingTB{TB: t}
	failRec.SSR(mockT, failApp, "/")
	if !mockT.failed {
		t.Fatal("expected SSR failure on render error")
	}
}

type recordingTB struct {
	testing.TB
	failed bool
}

func (*recordingTB) Helper()                 {}
func (r *recordingTB) Error(...any)          { r.failed = true }
func (r *recordingTB) Errorf(string, ...any) { r.failed = true }
func (r *recordingTB) Fatal(...any)          { r.failed = true }
func (r *recordingTB) Fatalf(string, ...any) { r.failed = true }
