//go:build gosolid_dev

package gosolid_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// publicVite answers for a Vite dev server whose public/ holds files.
func publicVite(t *testing.T, files ...string) *httptest.Server {
	t.Helper()
	has := map[string]bool{}
	for _, f := range files {
		has[f] = true
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		file, isPublic := strings.CutPrefix(r.URL.Path, "/__gosolid/public")
		asked, _ := url.PathUnescape(r.URL.Query().Get("public"))
		switch {
		case r.URL.Path == gosolid.DevRoutesPath:
			_, _ = io.WriteString(w, `{"version":1,"routes":[`+
				`{"id":"/about","path":"/about","params":[],"module":"a","layouts":[],"meta":{},"data":{}},`+
				`{"id":"/[slug]","path":"/{slug}","params":["slug"],"module":"s","layouts":[],"meta":{},"data":{}}]}`)
		case r.URL.Path == "/__gosolid/serves" && has[asked]:
			w.WriteHeader(http.StatusNoContent)
		case isPublic && has[file]:
			if strings.HasSuffix(file, ".gz") {
				w.Header().Set("Content-Encoding", "gzip") // as Vite does
			}
			if strings.Contains(file, "#") {
				w.Header()["Content-Type"] = nil // as the plugin does
			}
			_, _ = io.WriteString(w, "public:"+r.URL.RequestURI())
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestDevPublicFiles(t *testing.T) {
	vite := publicVite(t, "/plain.svg", "/img/a.svg", "/my file.txt", "/LICENSE", "/docs.txt", "/old.txt", "/about",
		"/index.html", "/assets/a.svg", "/.env", "/.well-known/x", "/docs.txt.gz", "/only.gz")
	app := mustNew(t, gosolid.WithDevProxy(vite.URL),
		gosolid.WithRewrite("/llms.txt", "/docs.txt"),
		gosolid.WithRewrite("/r/{name}", "/img/{name}?v=1"),
		gosolid.WithRedirect("/old.txt", "/docs.txt", http.StatusFound))

	for target, want := range map[string]string{
		"/plain.svg":     "/plain.svg",
		"/plain.svg?url": "/plain.svg",
		"/img/a.svg":     "/img/a.svg",
		"/my%20file.txt": "/my%20file.txt",
		"/LICENSE":       "/LICENSE",
		"/only.gz":       "/only.gz",
		"/llms.txt":      "/docs.txt",
		"/r/a.svg":       "/img/a.svg",
	} {
		rec := serve(t, app, http.MethodGet, target)
		if rec.Code != http.StatusOK || rec.Body.String() != "public:/__gosolid/public"+want {
			t.Errorf("GET %s = %d %q", target, rec.Code, rec.Body.String())
		}
		if id := rec.Header().Get(gosolid.HeaderBuildID); id != gosolid.DevBuildID {
			t.Errorf("GET %s: build ID %q", target, id)
		}
	}
	// An archive is a download, not an encoding of only.
	if h := serve(t, app, http.MethodGet, "/only.gz").Header(); h.Get("Content-Encoding") != "" || h.Get("Content-Type") == "" {
		t.Errorf("GET /only.gz: headers %v", h)
	}
	// The files a build doesn't serve from the root, and a route that hides one.
	for _, target := range []string{"/index.html", "/assets/a.svg", "/.env", "/.well-known/x", "/docs.txt.gz", "/about", "/gone.svg", "/plain.svg/", "/"} {
		if rec := serve(t, app, http.MethodGet, target); strings.Contains(rec.Body.String(), "public:") {
			t.Errorf("GET %s came from public/", target)
		}
	}
	if rec := serve(t, app, http.MethodPost, "/plain.svg"); strings.Contains(rec.Body.String(), "public:") {
		t.Error("POST /plain.svg came from public/")
	}
	if rec := serve(t, app, http.MethodGet, "/old.txt"); rec.Code != http.StatusFound || rec.Header().Get("Location") != "/docs.txt" {
		t.Errorf("GET /old.txt = %d to %q", rec.Code, rec.Header().Get("Location"))
	}
	if rec := serve(t, app, http.MethodGet, "/__gosolid/public/plain.svg"); rec.Code != http.StatusNotFound {
		t.Errorf("GET /__gosolid/public/plain.svg = %d", rec.Code)
	}
}

func TestDevPublicFilesLiteralPercentAndHash(t *testing.T) {
	vite := publicVite(t, "/sale-50%.txt", "/a%zz.txt", "/pct-%41.txt", "/100%25.txt", "/%61bout", "/h#q.txt", "/h#q.css", "/d%#/a%.txt",
		"/about", "/back\\slash.txt", "/.env%", "/../secret%.txt")
	app := mustNew(t, gosolid.WithDevProxy(vite.URL))
	for _, target := range []string{
		"/sale-50%25.txt", "/a%25zz.txt", "/pct-%2541.txt", "/100%2525.txt", "/%2561bout", "/h%23q.txt", "/d%25%23/a%25.txt",
	} {
		rec := serve(t, app, http.MethodGet, target)
		if rec.Code != http.StatusOK || rec.Body.String() != "public:/__gosolid/public"+target {
			t.Errorf("GET %s = %d %q", target, rec.Code, rec.Body.String())
		}
	}
	// The plugin leaves the type of a "#" name to Go.
	if ct := serve(t, app, http.MethodGet, "/h%23q.css").Header().Get("Content-Type"); ct != "text/css; charset=utf-8" {
		t.Errorf("GET /h%%23q.css: Content-Type %q", ct)
	}
	// The static route still wins, and unsafe paths stay unserved.
	for _, target := range []string{
		"/about", "/%61bout", "/back%5Cslash.txt", "/.env%25", "/../secret%25.txt",
		"/%2e%2e/secret%25.txt", "/..%2fsecret%25.txt",
	} {
		if rec := serve(t, app, http.MethodGet, target); strings.Contains(rec.Body.String(), "public:") {
			t.Errorf("GET %s came from public/", target)
		}
	}
}
