//go:build gosolid_dev

package gosolid_test

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// routeVite serves routes.json with /a, /b, /c and a not-found route, and
// a bundle per ?route= set that names the revision and the routes.
type routeVite struct {
	mu      sync.Mutex
	rev     int
	fetches []string    // the route query of each ssr.js request, in order
	fail    string      // when set, ssr.js answers 500 with this error
	gate    chan string // when set, each ssr.js request sends its query here and waits for release
	release chan struct{}
}

func (v *routeVite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	v.mu.Lock()
	rev, fail, gate, release := v.rev, v.fail, v.gate, v.release
	v.mu.Unlock()
	switch r.URL.Path {
	case gosolid.DevRoutesPath:
		etag := fmt.Sprintf(`"r%d"`, rev)
		w.Header().Set("ETag", etag)
		w.Header().Set(gosolid.HeaderSSRRev, fmt.Sprint(rev))
		if r.Header.Get("If-None-Match") == etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		route := func(id, path string) string {
			return fmt.Sprintf(`{"id":%q,"path":%q,"params":[],"module":"m","layouts":[],"meta":{},"data":{"d":{"capability":"cap"}}}`, id, path)
		}
		_, _ = fmt.Fprintf(w, `{"version":1,"routes":[%s,%s,%s,%s]}`,
			route("/a", "/a"), route("/b", "/b"), route("/c", "/c"), route(gosolid.NotFoundRouteID, "/_not-found"))
	case gosolid.DevSSRPath:
		query := strings.Join(r.URL.Query()["route"], ",")
		v.mu.Lock()
		v.fetches = append(v.fetches, query)
		v.mu.Unlock()
		if gate != nil {
			gate <- query
			<-release
		}
		if fail != "" {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = fmt.Fprintf(w, `{"error":%q}`, fail)
			return
		}
		_, _ = fmt.Fprintf(w, "bundle-%d[%s]", rev, query)
	default:
		http.NotFound(w, r)
	}
}

func (v *routeVite) set(f func(v *routeVite)) {
	v.mu.Lock()
	defer v.mu.Unlock()
	f(v)
}

func (v *routeVite) fetched() []string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return slices.Clone(v.fetches)
}

// builtRuntimes records every runtime a factory built, by bundle.
type builtRuntimes struct {
	mu  sync.Mutex
	all []*devRuntime
}

func (b *builtRuntimes) factory(rc gosolid.RuntimeConfig) (gosolid.Runtime, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	rt := &devRuntime{bundle: string(rc.Bundle), closed: make(chan struct{})}
	b.all = append(b.all, rt)
	return rt, nil
}

func (b *builtRuntimes) get(bundle string) *devRuntime {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, rt := range b.all {
		if rt.bundle == bundle {
			return rt
		}
	}
	return nil
}

func (b *builtRuntimes) count() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.all)
}

func isClosed(rt *devRuntime) bool {
	select {
	case <-rt.closed:
		return true
	default:
		return false
	}
}

func waitClosed(t *testing.T, rt *devRuntime, name string) {
	t.Helper()
	select {
	case <-rt.closed:
	case <-time.After(5 * time.Second):
		t.Fatalf("%s was not closed", name)
	}
}

func routeApp(t *testing.T, v *routeVite, built *builtRuntimes) *gosolid.App {
	t.Helper()
	vite := httptest.NewServer(v)
	t.Cleanup(vite.Close)
	app := mustNew(t, gosolid.WithDevProxy(vite.URL), gosolid.WithRuntimeFactory(built.factory))
	app.Handle("cap", gosolid.NewLoader(func(_ context.Context, _ struct{}) (string, error) { return "v", nil }))
	return app
}

func TestDevRuntimePerRoute(t *testing.T) {
	v := &routeVite{rev: 1}
	built := &builtRuntimes{}
	app := routeApp(t, v, built)

	for _, c := range []struct {
		path string
		code int
		body string
	}{
		{"/a", http.StatusOK, `bundle-1[/a]:/a:"v"`},
		{"/a", http.StatusOK, `bundle-1[/a]:/a:"v"`},
		{"/b", http.StatusOK, `bundle-1[/b]:/b:"v"`},
		// A path no route matches renders the not-found route's own bundle.
		{"/nowhere", http.StatusNotFound, `bundle-1[not-found]:/nowhere:"v"`},
		{"/elsewhere", http.StatusNotFound, `bundle-1[not-found]:/elsewhere:"v"`},
	} {
		if rec := serve(t, app, http.MethodGet, c.path); rec.Code != c.code || rec.Body.String() != c.body {
			t.Errorf("GET %s = %d %q, want %d %q", c.path, rec.Code, rec.Body.String(), c.code, c.body)
		}
	}
	// /_data needs no runtime, so it builds none.
	if rec := serve(t, app, http.MethodGet, "/_data?path=/c"); rec.Code != http.StatusOK {
		t.Errorf("/_data = %d", rec.Code)
	}
	if got, want := v.fetched(), []string{"/a", "/b", "not-found"}; !slices.Equal(got, want) {
		t.Errorf("ssr.js fetches = %q, want %q", got, want)
	}

	// A new revision builds each route again on its next render, and
	// retires every runtime of the old one, visited again or not.
	v.set(func(v *routeVite) { v.rev = 2 })
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusOK || rec.Body.String() != `bundle-2[/a]:/a:"v"` {
		t.Fatalf("rev 2 /a = %d %q", rec.Code, rec.Body.String())
	}
	for _, bundle := range []string{"bundle-1[/a]", "bundle-1[/b]", "bundle-1[not-found]"} {
		waitClosed(t, built.get(bundle), bundle)
	}
	if got, want := v.fetched(), []string{"/a", "/b", "not-found", "/a"}; !slices.Equal(got, want) {
		t.Errorf("ssr.js fetches = %q, want %q", got, want)
	}

	current := built.get("bundle-2[/a]")
	if isClosed(current) {
		t.Fatal("the current revision's runtime was closed")
	}
	if err := app.Close(); err != nil {
		t.Fatal(err)
	}
	if !isClosed(current) {
		t.Error("Close left a route runtime open")
	}
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("after Close /a = %d, want 503", rec.Code)
	}
	if n := built.count(); n != 4 {
		t.Errorf("built %d runtimes, want 4", n)
	}
}

func TestDevRuntimeLoaderNotFound(t *testing.T) {
	v := &routeVite{rev: 1}
	built := &builtRuntimes{}
	vite := httptest.NewServer(v)
	defer vite.Close()
	app := mustNew(t, gosolid.WithDevProxy(vite.URL), gosolid.WithRuntimeFactory(built.factory))
	app.Handle("cap", gosolid.NewLoader(func(_ context.Context, _ struct{}) (string, error) { return "", gosolid.ErrNotFound }))
	defer func() { _ = app.Close() }()

	// The loader's 404 comes from /c's own runtime; its bundle holds the
	// not-found route too, so the page can render it.
	if rec := serve(t, app, http.MethodGet, "/c"); rec.Code != http.StatusNotFound {
		t.Errorf("/c = %d, want 404", rec.Code)
	}
	if got, want := v.fetched(), []string{"/c"}; !slices.Equal(got, want) {
		t.Errorf("ssr.js fetches = %q, want %q", got, want)
	}
}

func TestDevRuntimeViews(t *testing.T) {
	v := &routeVite{rev: 1}
	app := routeApp(t, v, &builtRuntimes{})
	defer func() { _ = app.Close() }()
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.Path}}
		if p := r.URL.Query().Get("p"); p != "" {
			views = append(views, gosolid.ViewRequest{Name: "peek", Path: p})
		}
		return views
	})
	// One runtime holds every route the views show, whatever their order.
	for _, path := range []string{"/b?p=/a", "/a?p=/b", "/a?p=/a"} {
		if rec := serve(t, app, http.MethodGet, path); rec.Code != http.StatusOK {
			t.Errorf("GET %s = %d", path, rec.Code)
		}
	}
	if got, want := v.fetched(), []string{"/a,/b", "/a"}; !slices.Equal(got, want) {
		t.Errorf("ssr.js fetches = %q, want %q", got, want)
	}
}

func TestDevRuntimeConcurrentBuilds(t *testing.T) {
	gate := make(chan string)
	release := make(chan struct{})
	v := &routeVite{rev: 1, gate: gate, release: release}
	built := &builtRuntimes{}
	app := routeApp(t, v, built)
	defer func() { _ = app.Close() }()

	var wg sync.WaitGroup
	codes := make(chan int, 20)
	for i := range 20 {
		path := []string{"/a", "/b"}[i%2]
		wg.Go(func() { codes <- serve(t, app, http.MethodGet, path).Code })
	}
	// Both routes' builds are in flight at once: neither waits on the other.
	var started []string
	for range 2 {
		select {
		case q := <-gate:
			started = append(started, q)
		case <-time.After(5 * time.Second):
			t.Fatalf("builds started: %q, want /a and /b at once", started)
		}
	}
	close(release)
	wg.Wait()
	close(codes)
	for code := range codes {
		if code != http.StatusOK {
			t.Errorf("concurrent render = %d", code)
		}
	}
	slices.Sort(started)
	if !slices.Equal(started, []string{"/a", "/b"}) {
		t.Errorf("builds started = %q", started)
	}
	// Ten requests per route shared one build each.
	if got := v.fetched(); len(got) != 2 {
		t.Errorf("ssr.js fetches = %q, want one per route", got)
	}
	if n := built.count(); n != 2 {
		t.Errorf("built %d runtimes, want 2", n)
	}
}

func TestDevRuntimeBuildFailure(t *testing.T) {
	v := &routeVite{rev: 1, fail: "gosolid[GS403]: src/routes/a/page.tsx: Unexpected token"}
	app := routeApp(t, v, &builtRuntimes{})
	defer func() { _ = app.Close() }()

	// The dev server's error shows on the dev error page, and isn't kept.
	for range 2 {
		rec := serve(t, app, http.MethodGet, "/a")
		if rec.Code != http.StatusInternalServerError || !strings.Contains(rec.Body.String(), "Unexpected token") {
			t.Fatalf("/a with a broken build = %d %q", rec.Code, rec.Body.String())
		}
	}
	v.set(func(v *routeVite) { v.fail = "" })
	if rec := serve(t, app, http.MethodGet, "/a"); rec.Code != http.StatusOK {
		t.Errorf("/a once fixed = %d", rec.Code)
	}
	if got := v.fetched(); len(got) != 3 {
		t.Errorf("ssr.js fetches = %q, want 3", got)
	}
}

// slowRuntime blocks each render until release closes.
type slowRuntime struct {
	started chan struct{}
	release chan struct{}
	closed  chan struct{}
}

func (s *slowRuntime) Render(_ context.Context, _ gosolid.RenderRequest, _ gosolid.LoaderFunc, out io.Writer) error {
	s.started <- struct{}{}
	<-s.release
	_, err := io.WriteString(out, "slow")
	return err
}

func (s *slowRuntime) Close() error {
	close(s.closed)
	return nil
}

func TestDevRuntimeRetireWaitsForRenders(t *testing.T) {
	v := &routeVite{rev: 1}
	vite := httptest.NewServer(v)
	defer vite.Close()
	var mu sync.Mutex
	var runtimes []*slowRuntime
	app := mustNew(t, gosolid.WithDevProxy(vite.URL), gosolid.WithRuntimeFactory(func(gosolid.RuntimeConfig) (gosolid.Runtime, error) {
		mu.Lock()
		defer mu.Unlock()
		rt := &slowRuntime{started: make(chan struct{}, 1), release: make(chan struct{}), closed: make(chan struct{})}
		runtimes = append(runtimes, rt)
		return rt, nil
	}))
	defer func() { _ = app.Close() }()

	done := make(chan int, 1)
	go func() { done <- serve(t, app, http.MethodGet, "/a").Code }()
	var first *slowRuntime
	for first == nil {
		mu.Lock()
		if len(runtimes) > 0 {
			first = runtimes[0]
		}
		mu.Unlock()
		time.Sleep(time.Millisecond)
	}
	<-first.started

	// A new revision retires the runtime, but not under the render on it.
	v.set(func(v *routeVite) { v.rev = 2 })
	if rec := serve(t, app, http.MethodGet, "/_data?path=/a"); rec.Code != http.StatusOK {
		t.Fatalf("/_data = %d", rec.Code)
	}
	time.Sleep(20 * time.Millisecond)
	select {
	case <-first.closed:
		t.Fatal("the runtime closed during a render")
	default:
	}
	close(first.release)
	if code := <-done; code != http.StatusOK {
		t.Errorf("render = %d", code)
	}
	select {
	case <-first.closed:
	case <-time.After(5 * time.Second):
		t.Fatal("the old revision's runtime was not closed after its render")
	}
}
