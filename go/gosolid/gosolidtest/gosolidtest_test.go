package gosolidtest_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"slices"
	"strings"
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

// lateRuntime streams a whole page and then fails, as a render that times
// out inside <Loading> does.
type lateRuntime struct{ stubRuntime }

func (l lateRuntime) Render(_ context.Context, _ gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
	if _, err := io.WriteString(out, l.html); err != nil {
		return err
	}
	return l.err
}

// loadRuntime renders an error page when the route's data fails.
type loadRuntime struct{ stubRuntime }

func (l loadRuntime) Render(ctx context.Context, _ gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	_, _ = data(ctx, 0, "item")
	_, err := io.WriteString(out, l.html)
	return err
}

func TestSSRReportsErrorsOnEncodedPaths(t *testing.T) {
	const page = "<!doctype html><html><body>ok</body></html>"
	cause := errors.New("the cause")
	dist := fstest.MapFS{"routes.json": {Data: []byte(`{"version": 1, "routes": [
		{"id": "item", "path": "/items/{id}", "params": ["id"], "module": "i.tsx", "layouts": [], "meta": {}, "data": {"item": {"capability": "item"}}}
	]}`)}}
	for _, tt := range []struct {
		name   string
		rt     gosolid.Runtime
		status string // "" when the page is fine
	}{
		{"failed render", stubRuntime{err: cause}, "status 500"},
		{"failed after the shell", lateRuntime{stubRuntime{html: page, err: cause}}, "status 200"},
		{"failed loader", loadRuntime{stubRuntime{html: page}}, "status 500"},
		{"healthy", stubRuntime{html: page}, ""},
	} {
		for _, path := range []string{"/items/broken", "/items/broken%20caf%C3%A9", "/items/broken%2Fx", "/items/caf%C3%A9?q=1"} {
			t.Run(tt.name+" "+path, func(t *testing.T) {
				rec := gosolidtest.NewRecorder()
				app, err := gosolid.New(
					gosolid.WithDist(dist),
					gosolid.WithRuntime(tt.rt),
					gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
					rec.Option(),
				)
				if err != nil {
					t.Fatal(err)
				}
				defer func() { _ = app.Close() }()
				app.Handle("item", gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, cause }))
				tb := &recordingTB{TB: t}
				rec.SSR(tb, app, path)
				if tt.status == "" {
					if tb.failed {
						t.Errorf("a healthy page failed: %s", tb.msg)
					}
					return
				}
				if !strings.Contains(tb.msg, tt.status) || !strings.Contains(tb.msg, cause.Error()) {
					t.Errorf("SSR reported %q, want %s with the cause", tb.msg, tt.status)
				}
			})
		}
	}
}

type recordingTB struct {
	testing.TB
	failed bool
	msg    string
}

func (*recordingTB) Helper()                 {}
func (r *recordingTB) Error(args ...any)     { r.failed, r.msg = true, fmt.Sprint(args...) }
func (r *recordingTB) Errorf(string, ...any) { r.failed = true }
func (r *recordingTB) Fatal(...any)          { r.failed = true }
func (r *recordingTB) Fatalf(string, ...any) { r.failed = true }
