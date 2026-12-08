//go:build gosolid_dev

package gosolid_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// manifestVite serves routes.json from body, with an ETag that changes
// with rev.
type manifestVite struct {
	mu   sync.Mutex
	rev  int
	body string
}

func (v *manifestVite) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != gosolid.DevRoutesPath {
		http.NotFound(w, r)
		return
	}
	v.mu.Lock()
	rev, body := v.rev, v.body
	v.mu.Unlock()
	etag := fmt.Sprintf(`"r%d"`, rev)
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	_, _ = fmt.Fprint(w, body)
}

func TestDevAppMatch(t *testing.T) {
	v := &manifestVite{rev: 1, body: matchRoutes}
	vite := httptest.NewServer(v)
	defer vite.Close()
	rt := &fakeRuntime{}
	app := mustNew(t, gosolid.WithDevProxy(vite.URL), gosolid.WithRuntime(rt))
	defer func() { _ = app.Close() }()
	app.AllowClientMeta("overlay")

	var parents []string
	resolve := overlayViews(app)
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		m, _ := app.Match(r.URL.EscapedPath())
		parents = append(parents, m.ParentPath)
		return resolve(r)
	})

	// The first request fetches the manifest before the resolver runs.
	if rec := serve(t, app, http.MethodGet, "/projects/abc/edit"); rec.Code != http.StatusOK {
		t.Fatalf("GET = %d %s", rec.Code, rec.Body)
	}
	want := []gosolid.ViewRequest{{Name: "page", Path: "/projects/abc"}, {Name: "overlay", Path: "/projects/abc/edit"}}
	if !slices.Equal(rt.got.Views, want) {
		t.Errorf("rev 1 views = %+v, want %+v", rt.got.Views, want)
	}

	// Drop the project page: the next request sees the new manifest, and
	// the overlay's parent moves up to /projects.
	v.mu.Lock()
	v.rev, v.body = 2, `{"version":1,"routes":[
{"id":"projects","path":"/projects","params":[],"module":"projects","layouts":[],"meta":{},"data":{}},
{"id":"project-edit","path":"/projects/{id}/edit","params":["id"],"module":"edit","layouts":[],"meta":{"overlay":true},"data":{}}
]}`
	v.mu.Unlock()
	if rec := serve(t, app, http.MethodGet, "/projects/abc/edit"); rec.Code != http.StatusOK {
		t.Fatalf("GET rev 2 = %d %s", rec.Code, rec.Body)
	}
	want = []gosolid.ViewRequest{{Name: "page", Path: "/projects"}, {Name: "overlay", Path: "/projects/abc/edit"}}
	if !slices.Equal(rt.got.Views, want) {
		t.Errorf("rev 2 views = %+v, want %+v", rt.got.Views, want)
	}
	if !slices.Equal(parents, []string{"/projects/abc", "/projects"}) {
		t.Errorf("parents seen by the resolver = %q", parents)
	}
	if m, ok := app.Match("/projects/abc"); ok {
		t.Errorf("Match after the page was removed = %+v", m)
	}
}
