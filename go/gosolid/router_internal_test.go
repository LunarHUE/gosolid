package gosolid

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"
)

func mustNewInternal(t *testing.T, opts ...Option) *App {
	t.Helper()
	a, err := New(opts...)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestResolveRequestViews(t *testing.T) {
	a := mustNewInternal(t, WithLimits(Limits{MaxViewsPerRequest: 2}))
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/a%2Fb?p=/peek", http.NoBody)
	views, err := a.resolveRequestViews(r)
	if err != nil || len(views) != 1 || views[0] != (ViewRequest{Name: DefaultView, Path: "/a%2Fb"}) {
		t.Errorf("default = %+v %v", views, err)
	}

	a.ResolveViews(func(r *http.Request) []ViewRequest {
		out := []ViewRequest{{Name: DefaultView, Path: r.URL.EscapedPath()}}
		for _, p := range r.URL.Query()["p"] {
			out = append(out, ViewRequest{Name: "peek", Path: p})
		}
		return out
	})
	if views, err := a.resolveRequestViews(r); err != nil || len(views) != 2 {
		t.Errorf("two views = %+v %v", views, err)
	}
	r = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/?p=/a&p=/b", http.NoBody)
	if _, err := a.resolveRequestViews(r); !errors.Is(err, ErrTooManyViews) {
		t.Errorf("three views: %v", err)
	}
	r = httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/?p=//evil.com", http.NoBody)
	if _, err := a.resolveRequestViews(r); !errors.Is(err, ErrBadPath) {
		t.Errorf("unsafe peek: %v", err)
	}
}

func TestNewLoadsMatcher(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("..", "..", "contract", "routes.json"))
	if err != nil {
		t.Skip("contract/routes.json not present")
	}
	a := mustNewInternal(t, WithDist(fstest.MapFS{RoutesFile: {Data: b}}))
	if a.matcher() == nil {
		t.Fatal("routes.json in webFS was not loaded")
	}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/machines/m1", http.NoBody)
	views, err := a.resolveRequestViews(r)
	if err != nil {
		t.Fatal(err)
	}
	got, err := MatchViews(a.matcher(), views, r.URL.EscapedPath(), r.URL.Query())
	if err != nil || len(got) != 1 || !got[0].Matched {
		t.Fatalf("MatchViews = %+v %v", got, err)
	}
	m := got[0].Match
	if m.Route.ID != "machines-detail" || m.Params["id"] != "m1" ||
		string(m.Meta["auth"]) != `{ "session": "required" }` ||
		len(m.Data) != 1 || string(m.Data[0].Input) != `{"id":"m1"}` {
		t.Errorf("match = %+v", m)
	}
	if rm, ok, err := a.matcher().Match("/"); err != nil || !ok || rm.Route.ID != "index" {
		t.Errorf("index = %q %v %v", rm.Route.ID, ok, err)
	}
	if mustNewInternal(t).matcher() != nil {
		t.Error("matcher without webFS")
	}
}
