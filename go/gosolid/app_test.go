package gosolid_test

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"regexp"
	"sync/atomic"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const distRoutes = `{"version":1,"routes":[{"id":"home","path":"/","params":[],"module":"home","layouts":[],"meta":{},"data":{}}]}`

// distFS is a vite build under dist/, the way //go:embed all:dist holds it.
func distFS(ssr string) fstest.MapFS {
	return fstest.MapFS{
		"dist/routes.json":          {Data: []byte(distRoutes)},
		"dist/ssr.js":               {Data: []byte(ssr)},
		"dist/client/assets/app.js": {Data: []byte("console.log(1)")},
		"dist/client/favicon.ico":   {Data: []byte("ico")},
	}
}

// ownedRuntime renders the bundle it was built from and counts closes.
type ownedRuntime struct {
	bundle string
	closes atomic.Int32
}

func (o *ownedRuntime) Render(_ context.Context, _ gosolid.RenderRequest, _ gosolid.LoaderFunc, out io.Writer) error {
	_, err := io.WriteString(out, "bundle="+o.bundle)
	return err
}

func (o *ownedRuntime) Close() error {
	o.closes.Add(1)
	return nil
}

// factory returns a RuntimeFactory and the runtimes it has built.
func factory() (gosolid.RuntimeFactory, *[]*ownedRuntime) {
	var built []*ownedRuntime
	return func(rc gosolid.RuntimeConfig) (gosolid.Runtime, error) {
		if rc.Logger == nil {
			return nil, errors.New("no logger")
		}
		rt := &ownedRuntime{bundle: string(rc.Bundle)}
		built = append(built, rt)
		return rt, nil
	}, &built
}

func TestWithDist(t *testing.T) {
	sub, err := fs.Sub(distFS("ssr-1"), "dist")
	if err != nil {
		t.Fatal(err)
	}
	for name, fsys := range map[string]fs.FS{"embed root": distFS("ssr-1"), "subbed": sub} {
		t.Run(name, func(t *testing.T) {
			fn, built := factory()
			app := mustNew(t, gosolid.WithDist(fsys), gosolid.WithRuntimeFactory(fn))
			if rec := serve(t, app, http.MethodGet, "/"); rec.Code != http.StatusOK || rec.Body.String() != "bundle=ssr-1" {
				t.Errorf("GET / = %d %q", rec.Code, rec.Body.String())
			}
			if rec := serve(t, app, http.MethodGet, "/_client/assets/app.js"); rec.Code != http.StatusOK {
				t.Errorf("asset = %d", rec.Code)
			}
			if rec := serve(t, app, http.MethodGet, "/favicon.ico"); rec.Code != http.StatusOK || rec.Body.String() != "ico" {
				t.Errorf("favicon = %d %q", rec.Code, rec.Body.String())
			}
			if rec := serve(t, app, http.MethodGet, "/nope"); rec.Code != http.StatusNotFound {
				t.Errorf("unrouted = %d, want 404 from routes.json", rec.Code)
			}
			if len(*built) != 1 {
				t.Errorf("factory ran %d times, want 1", len(*built))
			}
		})
	}
}

func TestBuildID(t *testing.T) {
	hex12 := regexp.MustCompile(`^[0-9a-f]{12}$`)
	a := mustNew(t, gosolid.WithDist(distFS("a"))).BuildID()
	if !hex12.MatchString(a) {
		t.Fatalf("BuildID = %q, want 12 hex digits", a)
	}
	if again := mustNew(t, gosolid.WithDist(distFS("a"))).BuildID(); again != a {
		t.Errorf("BuildID changed between identical builds: %q, %q", a, again)
	}
	if b := mustNew(t, gosolid.WithDist(distFS("b"))).BuildID(); b == a {
		t.Errorf("BuildID %q didn't change with the SSR bundle", b)
	}
	asset := distFS("a")
	asset["dist/client/assets/app.js"] = &fstest.MapFile{Data: []byte("console.log(2)")}
	if c := mustNew(t, gosolid.WithDist(asset)).BuildID(); c == a {
		t.Errorf("BuildID %q didn't change with a client asset", c)
	}
	if got := mustNew(t, gosolid.WithDist(distFS("a")), gosolid.WithBuildID("v7")).BuildID(); got != "v7" {
		t.Errorf("WithBuildID: BuildID = %q", got)
	}
	if got := mustNew(t, gosolid.WithDist(distFS("a")), gosolid.WithDevProxy("http://127.0.0.1:1")).BuildID(); got != gosolid.DevBuildID {
		t.Errorf("dev: BuildID = %q, want %q", got, gosolid.DevBuildID)
	}
	if got := mustNew(t).BuildID(); got != "" {
		t.Errorf("no build: BuildID = %q, want none", got)
	}
}

func TestRuntimeFactoryErrors(t *testing.T) {
	fn, _ := factory()
	noSSR := distFS("")
	delete(noSSR, "dist/ssr.js")
	boom := errors.New("boom")
	for name, opts := range map[string][]gosolid.Option{
		"no build":    {gosolid.WithRuntimeFactory(fn)},
		"no ssr.js":   {gosolid.WithDist(noSSR), gosolid.WithRuntimeFactory(fn)},
		"factory err": {gosolid.WithDist(distFS("x")), gosolid.WithRuntimeFactory(func(gosolid.RuntimeConfig) (gosolid.Runtime, error) { return nil, boom })},
		"nil runtime": {gosolid.WithDist(distFS("x")), gosolid.WithRuntimeFactory(func(gosolid.RuntimeConfig) (gosolid.Runtime, error) { return nil, nil })},
		"bad routes":  {gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte("{")}})},
	} {
		if app, err := gosolid.New(opts...); err == nil || app != nil {
			t.Errorf("%s: New = %v, %v; want an error", name, app, err)
		}
	}
	if _, err := gosolid.New(gosolid.WithDist(distFS("x")), gosolid.WithRuntimeFactory(func(gosolid.RuntimeConfig) (gosolid.Runtime, error) { return nil, boom })); !errors.Is(err, boom) {
		t.Errorf("factory error not wrapped: %v", err)
	}
}

func TestRuntimeFactoryNotCalledInDev(t *testing.T) {
	fn, built := factory()
	// A fresh checkout: dist/ has nothing but .gitkeep.
	dist := fstest.MapFS{"dist/.gitkeep": {}}
	app := mustNew(t, gosolid.WithDist(dist), gosolid.WithDevProxy("http://127.0.0.1:1"), gosolid.WithRuntimeFactory(fn))
	if len(*built) != 0 {
		t.Errorf("factory ran %d times in New with a dev proxy", len(*built))
	}
	if err := app.Close(); err != nil {
		t.Error(err)
	}
}

func TestRuntimeWinsOverFactory(t *testing.T) {
	fn, built := factory()
	rt := &ownedRuntime{bundle: "explicit"}
	app := mustNew(t, gosolid.WithDist(distFS("x")), gosolid.WithRuntimeFactory(fn), gosolid.WithRuntime(rt))
	if len(*built) != 0 {
		t.Errorf("factory ran with WithRuntime set")
	}
	if rec := serve(t, app, http.MethodGet, "/"); rec.Body.String() != "bundle=explicit" {
		t.Errorf("GET / = %q", rec.Body.String())
	}
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}
	if n := rt.closes.Load(); n != 0 {
		t.Errorf("Close closed a WithRuntime runtime %d times", n)
	}
}

func TestClose(t *testing.T) {
	fn, built := factory()
	app := mustNew(t, gosolid.WithDist(distFS("x")), gosolid.WithRuntimeFactory(fn))
	for range 2 {
		if err := app.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if n := (*built)[0].closes.Load(); n != 1 {
		t.Errorf("runtime closed %d times, want 1", n)
	}
	if rec := serve(t, app, http.MethodGet, "/"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GET / after Close = %d, want 503", rec.Code)
	}
	if err := (*gosolid.App)(nil).Close(); err != nil {
		t.Errorf("nil App Close = %v", err)
	}
}
