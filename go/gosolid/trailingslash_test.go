package gosolid_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const slashRoutes = `{"version":1,"routes":[
{"id":"index","path":"/","params":[],"module":"index","layouts":[],"meta":{},"data":{}},
{"id":"vms","path":"/cluster/vms","params":[],"module":"vms","layouts":[],"meta":{},"data":{}},
{"id":"vm","path":"/cluster/vms/{id}","params":["id"],"module":"vm","layouts":[],"meta":{},"data":{}},
{"id":"files","path":"/files/{path...}","params":["path"],"module":"files","layouts":[],"meta":{},"data":{}},
{"id":"settings","path":"/settings","params":[],"module":"settings","layouts":[],"meta":{},"data":{}},
{"id":"settings-slash","path":"/settings/","params":[],"module":"settings","layouts":[],"meta":{},"data":{}},
{"id":"not-found","path":"/_not-found","params":[],"module":"nf","layouts":[],"meta":{},"data":{}}
]}`

func slashApp(t *testing.T, opts ...gosolid.Option) *gosolid.App {
	t.Helper()
	dist := fstest.MapFS{"routes.json": {Data: []byte(slashRoutes)}}
	return mustNew(t, append([]gosolid.Option{gosolid.WithDist(dist), gosolid.WithRuntime(&fakeRuntime{})}, opts...)...)
}

func TestTrailingSlashRedirect(t *testing.T) {
	app := slashApp(t)
	tests := []struct {
		method, target string
		status         int
		location       string
	}{
		{http.MethodGet, "/cluster/vms/", http.StatusPermanentRedirect, "/cluster/vms"},
		{http.MethodHead, "/cluster/vms/", http.StatusPermanentRedirect, "/cluster/vms"},
		{http.MethodGet, "/cluster/vms/?q=a%20b&next=/x/&q=2", http.StatusPermanentRedirect, "/cluster/vms?q=a%20b&next=/x/&q=2"},
		{http.MethodGet, "/cluster/vms/a%2Fb%20c/", http.StatusPermanentRedirect, "/cluster/vms/a%2Fb%20c"},
		{http.MethodGet, "/files/a/b/", http.StatusPermanentRedirect, "/files/a/b"},

		// These are already the canonical path.
		{http.MethodGet, "/", http.StatusOK, ""},
		{http.MethodGet, "/?x=1", http.StatusOK, ""},
		{http.MethodGet, "/cluster/vms", http.StatusOK, ""},
		{http.MethodGet, "/files/", http.StatusOK, ""}, // no route matches /files
		{http.MethodGet, "/settings/", http.StatusOK, ""},

		{http.MethodGet, "/nowhere/", http.StatusNotFound, ""},
		{http.MethodPost, "/cluster/vms/", http.StatusMethodNotAllowed, ""},
		{http.MethodGet, "/_client/", http.StatusNotFound, ""},
		{http.MethodGet, "/_client/assets/", http.StatusNotFound, ""},
		{http.MethodGet, "/__gosolid/x/", http.StatusNotFound, ""},
	}
	for _, tt := range tests {
		rec := serve(t, app, tt.method, tt.target)
		if got := rec.Header().Get("Location"); rec.Code != tt.status || got != tt.location {
			t.Errorf("%s %s = %d %q, want %d %q", tt.method, tt.target, rec.Code, got, tt.status, tt.location)
		}
	}
}

func TestTrailingSlashRules(t *testing.T) {
	var upstream string
	up := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { upstream = r.RequestURI }))
	defer up.Close()
	app := slashApp(t,
		gosolid.WithProxy("/cluster/vms/api", up.URL),
		gosolid.WithRedirect("/cluster/vms/old/", "/settings", http.StatusFound),
		gosolid.WithRewrite("/alias/", "/cluster/vms/"),
	)

	if rec := serve(t, app, http.MethodGet, "/cluster/vms/api/?x=1"); rec.Code != http.StatusOK || upstream != "/cluster/vms/api/?x=1" {
		t.Errorf("proxied = %d, upstream got %q", rec.Code, upstream)
	}
	if rec := serve(t, app, http.MethodGet, "/cluster/vms/old/"); rec.Code != http.StatusFound || rec.Header().Get("Location") != "/settings" {
		t.Errorf("redirect rule = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	// A redirect here would show the browser the rewrite's target.
	if rec := serve(t, app, http.MethodGet, "/alias/"); rec.Code != http.StatusOK || rec.Header().Get("Location") != "" {
		t.Errorf("rewritten = %d %q", rec.Code, rec.Header().Get("Location"))
	}
}

// TestTrailingSlashRedirectRule covers rules that add the slash back. A 308
// from /x/ to /x would then send the browser around in circles.
func TestTrailingSlashRedirectRule(t *testing.T) {
	app := slashApp(t,
		gosolid.WithRedirect("/cluster/vms", "/cluster/vms/", http.StatusFound),
		gosolid.WithRedirect("/cluster/vms/{id}", "https://example.com/cluster/vms/{id}/", http.StatusFound),
		gosolid.WithRewrite("/files/a", "/files/b"),
	)
	for _, tt := range []struct {
		target   string
		status   int
		location string
	}{
		{"/cluster/vms?q=1", http.StatusFound, "/cluster/vms/?q=1"},
		{"/cluster/vms/?q=1", http.StatusOK, ""},
		{"/cluster/vms/abc", http.StatusFound, "https://example.com/cluster/vms/abc/"},
		{"/cluster/vms/abc/", http.StatusOK, ""},
		// Paths no redirect rule matches still lose the slash, and a
		// rewrite can't loop, so its path does too.
		{"/files/x/", http.StatusPermanentRedirect, "/files/x"},
		{"/files/a/", http.StatusPermanentRedirect, "/files/a"},
	} {
		rec := serve(t, app, http.MethodGet, tt.target)
		if got := rec.Header().Get("Location"); rec.Code != tt.status || got != tt.location {
			t.Errorf("GET %s = %d %q, want %d %q", tt.target, rec.Code, got, tt.status, tt.location)
		}
	}
}

func TestTrailingSlashMatch(t *testing.T) {
	app := slashApp(t)
	for path, want := range map[string]string{
		"/":                 "index",
		"/cluster/vms/":     "vms",
		"/cluster/vms/abc/": "vm",
		"/files/":           "files",
		"/settings":         "settings",
		"/settings/":        "settings-slash",
	} {
		if m, ok := app.Match(path); !ok || m.Route.ID != want {
			t.Errorf("Match(%q) = %q %v, want %q", path, m.Route.ID, ok, want)
		}
	}
	if m, _ := app.Match("/cluster/vms/abc/"); m.Params["id"] != "abc" || m.ParentPath != "/cluster/vms" {
		t.Errorf("Match = %+v", m)
	}
	if m, ok := app.Match("/nowhere/"); ok {
		t.Errorf("Match(/nowhere/) = %+v", m)
	}

	// The client asks for data under the path in its address bar.
	if rec := serve(t, app, http.MethodGet, "/_data?path=/cluster/vms/"); rec.Code != http.StatusOK {
		t.Errorf("/_data = %d %s", rec.Code, rec.Body)
	}
}

// TestTrailingSlashExplicitRoute has the same cases as the client's
// match.test.ts, so both sides pick the same route.
func TestTrailingSlashExplicitRoute(t *testing.T) {
	for _, path := range []string{"/settings/", "/settings/{$}"} {
		mx := mustMatcher(t, manifest(route("bare", "/settings"), route("slash", path), route("tls", "/settings/tls")))
		for target, want := range map[string]string{
			"/settings": "bare", "/settings/": "slash", "/settings/tls/": "tls", "/settings/x": "",
		} {
			if m, _, err := mx.Match(target); err != nil || m.Route.ID != want {
				t.Errorf("%s: Match(%q) = %q %v, want %q", path, target, m.Route.ID, err, want)
			}
		}
	}
}
