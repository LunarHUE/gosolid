package gosolid_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// getWith serves a GET of target with the given request headers, as name/value
// pairs.
func getWith(t *testing.T, h http.Handler, target string, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody)
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func etagOf(b []byte, suffix string) string {
	sum := sha256.Sum256(b)
	return `"` + base64.RawURLEncoding.EncodeToString(sum[:]) + suffix + `"`
}

func gunzip(t *testing.T, b []byte) string {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("reading gzip: %v", err)
	}
	return string(out)
}

// rootRoutes has a static /about, a /{slug} that would match every
// top-level file, and a not-found route.
const rootRoutes = `{"version":1,"routes":[
{"id":"about","path":"/about","params":[],"module":"a","layouts":[],"meta":{},"data":{}},
{"id":"robots","path":"/robots.txt","params":[],"module":"r","layouts":[],"meta":{},"data":{}},
{"id":"slug","path":"/{slug}","params":["slug"],"module":"s","layouts":[],"meta":{},"data":{}},
{"id":"__not_found","path":"/__not_found","params":[],"module":"n","layouts":[],"meta":{},"data":{}}
]}`

// pageRuntime writes "page:" and records the request, without loading data.
type pageRuntime struct{ got gosolid.RenderRequest }

func (p *pageRuntime) Render(_ context.Context, req gosolid.RenderRequest, _ gosolid.DataFunc, out io.Writer) error {
	p.got = req
	_, err := io.WriteString(out, "page:")
	return err
}

func (*pageRuntime) Close() error { return nil }

func TestRootStaticFiles(t *testing.T) {
	icon := []byte{0, 0, 1, 0, 1, 0}
	webFS := fstest.MapFS{
		"routes.json":                 {Data: []byte(rootRoutes)},
		"client/favicon.ico":          {Data: icon},
		"client/humans.txt":           {Data: []byte("hi")},
		"client/robots.txt":           {Data: []byte("User-agent: *")},
		"client/images/logo.svg":      {Data: []byte("<svg/>")},
		"client/site.webmanifest":     {Data: []byte("{}")},
		"client/index.html":           {Data: []byte("<html>")},
		"client/.gitkeep":             {Data: nil},
		"client/.vite/manifest.json":  {Data: []byte("{}")},
		"client/.well-known/security": {Data: []byte("x")},
		"client/assets/main-Ab3x.js":  {Data: []byte("hashed")},
	}
	rt := &pageRuntime{}
	h := mustNew(t, gosolid.WithDist(webFS), gosolid.WithRuntime(rt))

	rec := getWith(t, h, "/favicon.ico")
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), icon) {
		t.Fatalf("/favicon.ico = %d %q", rec.Code, rec.Body.String())
	}
	hdr := rec.Header()
	if hdr.Get("ETag") != etagOf(icon, "") {
		t.Errorf("ETag = %q", hdr.Get("ETag"))
	}
	if hdr.Get("X-Content-Type-Options") != "nosniff" || hdr.Get("Cache-Control") != "public, max-age=0, must-revalidate" {
		t.Errorf("headers = %v", hdr)
	}
	if rt.got.Views != nil {
		t.Error("a static file reached the runtime")
	}
	if rec := getWith(t, h, "/favicon.ico", "If-None-Match", etagOf(icon, "")); rec.Code != http.StatusNotModified {
		t.Errorf("If-None-Match = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodHead, "/favicon.ico"); rec.Code != http.StatusOK || rec.Body.Len() != 0 {
		t.Errorf("HEAD = %d %q", rec.Code, rec.Body.String())
	}

	for path, want := range map[string]string{
		"/humans.txt":       "hi",
		"/images/logo.svg":  "<svg/>",
		"/site.webmanifest": "{}",
	} {
		if rec := getWith(t, h, path); rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Errorf("%s = %d %q", path, rec.Code, rec.Body.String())
		}
	}
	if ct := getWith(t, h, "/site.webmanifest").Header().Get("Content-Type"); ct != "application/manifest+json" {
		t.Errorf("webmanifest Content-Type = %q", ct)
	}

	// Dotfiles, assets/ and index.html aren't served from the root. They go
	// to the page render, which renders a route or rejects the path.
	for _, path := range []string{"/.gitkeep", "/.vite/manifest.json", "/.well-known/security", "/assets/main-Ab3x.js", "/index.html"} {
		rec := getWith(t, h, path)
		if rec.Header().Get("ETag") != "" || rec.Body.String() == "{}" || rec.Body.String() == "hashed" || rec.Body.String() == "<html>" {
			t.Errorf("%s = %d %q, served from the client directory", path, rec.Code, rec.Body.String())
		}
	}

	// A file at a static route's path doesn't hide the route, and pages
	// still render, including through /{slug}.
	for _, path := range []string{"/robots.txt", "/about", "/docs"} {
		rt.got = gosolid.RenderRequest{}
		rec := getWith(t, h, path)
		if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "page:") || len(rt.got.Views) != 1 || rt.got.Views[0].Path != path {
			t.Errorf("%s = %d %q, views %v", path, rec.Code, rec.Body.String(), rt.got.Views)
		}
	}
	// Only GET and HEAD serve files.
	if rec := serve(t, h, http.MethodPost, "/favicon.ico"); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST /favicon.ico = %d", rec.Code)
	}
}

// Found by FuzzAssetServe: /_client/ served the client directory's
// dotfiles, such as the .gitkeep of an empty dist/ and Vite's manifest.
func TestClientDotfilesNotServed(t *testing.T) {
	webFS := fstest.MapFS{
		"client/.gitkeep":            {Data: []byte("keep")},
		"client/.vite/manifest.json": {Data: []byte("{}")},
		"client/assets/.hidden":      {Data: []byte("x")},
		"client/assets/app.js":       {Data: []byte("app")},
	}
	h := mustNew(t, gosolid.WithDist(webFS))
	for _, path := range []string{"/_client/.gitkeep", "/_client/.vite/manifest.json", "/_client/assets/.hidden"} {
		if rec := getWith(t, h, path); rec.Code != http.StatusNotFound {
			t.Errorf("%s = %d %q, want 404", path, rec.Code, rec.Body.String())
		}
	}
	if rec := getWith(t, h, "/_client/assets/app.js"); rec.Code != http.StatusOK || rec.Body.String() != "app" {
		t.Errorf("/_client/assets/app.js = %d %q", rec.Code, rec.Body.String())
	}
}

func TestRootStaticFilesWithoutRoutes(t *testing.T) {
	webFS := fstest.MapFS{"client/robots.txt": {Data: []byte("User-agent: *")}}
	h := mustNew(t, gosolid.WithDist(webFS))
	if rec := getWith(t, h, "/robots.txt"); rec.Code != http.StatusOK || rec.Body.String() != "User-agent: *" {
		t.Errorf("/robots.txt = %d %q", rec.Code, rec.Body.String())
	}
	if rec := getWith(t, mustNew(t), "/robots.txt"); rec.Code == http.StatusOK {
		t.Errorf("nil webFS served /robots.txt")
	}
}

// A "%" or "#" in a file's name is part of the name, not URL syntax.
func TestRootStaticFilesLiteralPercentAndHash(t *testing.T) {
	webFS := fstest.MapFS{
		"routes.json":            {Data: []byte(rootRoutes)},
		"client/sale-50%.txt":    {Data: []byte("sale")},
		"client/a%zz.txt":        {Data: []byte("bad hex")},
		"client/pct-%41.txt":     {Data: []byte("hex")},
		"client/100%25.txt":      {Data: []byte("escaped percent")},
		"client/%61bout":         {Data: []byte("not about")},
		"client/h#q.txt":         {Data: []byte("hash")},
		"client/d%#/a%.txt":      {Data: []byte("nested")},
		"client/about":           {Data: []byte("hidden")},
		"client/back\\slash.txt": {Data: []byte("unsafe")},
		"client/.env%":           {Data: []byte("unsafe")},
		"secret%.txt":            {Data: []byte("unsafe")},
	}
	h := mustNew(t, gosolid.WithDist(webFS), gosolid.WithRuntime(&pageRuntime{}))
	for target, want := range map[string]string{
		"/sale-50%25.txt":   "sale",
		"/a%25zz.txt":       "bad hex",
		"/pct-%2541.txt":    "hex",
		"/100%2525.txt":     "escaped percent",
		"/%2561bout":        "not about",
		"/h%23q.txt":        "hash",
		"/d%25%23/a%25.txt": "nested",
	} {
		if rec := getWith(t, h, target); rec.Code != http.StatusOK || rec.Body.String() != want {
			t.Errorf("GET %s = %d %q, want 200 %q", target, rec.Code, rec.Body.String(), want)
		}
	}
	// The static route still wins, and unsafe paths stay unserved.
	for _, target := range []string{
		"/about", "/%61bout", "/back%5Cslash.txt", "/.env%25", "/../secret%25.txt",
		"/%2e%2e/secret%25.txt", "/..%2fsecret%25.txt", "/%252e%252e/secret%25.txt",
	} {
		rec := getWith(t, h, target)
		if body := rec.Body.String(); rec.Header().Get("ETag") != "" || strings.Contains(body, "unsafe") || strings.Contains(body, "hidden") {
			t.Errorf("GET %s = %d %q, served from the client directory", target, rec.Code, body)
		}
	}
}

func TestPrecompressedAssets(t *testing.T) {
	js := []byte(strings.Repeat("console.log(1);", 10))
	webFS := fstest.MapFS{
		"client/.vite/gosolid-assets.json": {Data: []byte(`{"version":1,"hashed":["assets/app-BQDZ5bfZ.js"]}`)},
		"client/assets/app-BQDZ5bfZ.js":    {Data: js},
		"client/assets/app-BQDZ5bfZ.js.br": {Data: []byte("brotli-bytes")},
		"client/assets/app-BQDZ5bfZ.js.gz": {Data: []byte("gzip-bytes")},
		"client/robots.txt":                {Data: []byte("User-agent: *")},
		"client/robots.txt.gz":             {Data: []byte("gz-robots")},
	}
	h := mustNew(t, gosolid.WithDist(webFS))

	cases := []struct {
		accept, body, encoding, etag string
	}{
		{"gzip, deflate, br", "brotli-bytes", "br", etagOf(js, "-br")},
		{"br;q=0, gzip", "gzip-bytes", "gzip", etagOf(js, "-gz")},
		{"gzip;q=0.5", "gzip-bytes", "gzip", etagOf(js, "-gz")},
		{"*", "brotli-bytes", "br", etagOf(js, "-br")},
		{"*, br;q=0", "gzip-bytes", "gzip", etagOf(js, "-gz")},
		{"identity", string(js), "", etagOf(js, "")},
		{"", string(js), "", etagOf(js, "")},
		{"br;q=0, gzip;q=0", string(js), "", etagOf(js, "")},
	}
	for _, c := range cases {
		rec := getWith(t, h, "/_client/assets/app-BQDZ5bfZ.js", "Accept-Encoding", c.accept)
		hdr := rec.Header()
		if rec.Code != http.StatusOK || rec.Body.String() != c.body {
			t.Errorf("Accept-Encoding %q = %d %q, want %q", c.accept, rec.Code, rec.Body.String(), c.body)
			continue
		}
		if hdr.Get("Content-Encoding") != c.encoding {
			t.Errorf("Accept-Encoding %q: Content-Encoding = %q, want %q", c.accept, hdr.Get("Content-Encoding"), c.encoding)
		}
		if hdr.Get("ETag") != c.etag {
			t.Errorf("Accept-Encoding %q: ETag = %q, want %q", c.accept, hdr.Get("ETag"), c.etag)
		}
		if hdr.Get("Vary") != "Accept-Encoding" {
			t.Errorf("Accept-Encoding %q: Vary = %q", c.accept, hdr.Get("Vary"))
		}
		if ct := hdr.Get("Content-Type"); !strings.Contains(ct, "javascript") {
			t.Errorf("Accept-Encoding %q: Content-Type = %q", c.accept, ct)
		}
		if hdr.Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Errorf("Accept-Encoding %q: Cache-Control = %q", c.accept, hdr.Get("Cache-Control"))
		}
	}

	// Each encoding revalidates only against its own ETag.
	if rec := getWith(t, h, "/_client/assets/app-BQDZ5bfZ.js", "Accept-Encoding", "br", "If-None-Match", etagOf(js, "-br")); rec.Code != http.StatusNotModified {
		t.Errorf("br If-None-Match br ETag = %d", rec.Code)
	}
	if rec := getWith(t, h, "/_client/assets/app-BQDZ5bfZ.js", "Accept-Encoding", "gzip", "If-None-Match", etagOf(js, "-br")); rec.Code != http.StatusOK || rec.Body.String() != "gzip-bytes" {
		t.Errorf("gzip If-None-Match br ETag = %d %q", rec.Code, rec.Body.String())
	}
	if rec := getWith(t, h, "/_client/assets/app-BQDZ5bfZ.js", "If-None-Match", etagOf(js, "-gz")); rec.Code != http.StatusOK || rec.Body.String() != string(js) {
		t.Errorf("identity If-None-Match gz ETag = %d %q", rec.Code, rec.Body.String())
	}
	if rec := getWith(t, h, "/_client/assets/app-BQDZ5bfZ.js", "Accept-Encoding", "gzip", "If-None-Match", etagOf(js, "-gz")); rec.Code != http.StatusNotModified || rec.Header().Get("Vary") != "Accept-Encoding" {
		t.Errorf("gzip If-None-Match gz ETag = %d, Vary %q", rec.Code, rec.Header().Get("Vary"))
	}

	// Root files negotiate too, and the sidecar isn't a root file itself.
	rec := getWith(t, h, "/robots.txt", "Accept-Encoding", "gzip")
	if rec.Body.String() != "gz-robots" || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Errorf("/robots.txt gzip = %q, %q", rec.Body.String(), rec.Header().Get("Content-Encoding"))
	}
	if rec := getWith(t, h, "/robots.txt.gz"); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("/robots.txt.gz = %d, want the page render (503 without a runtime)", rec.Code)
	}
}

func TestGzipOnTheFly(t *testing.T) {
	js := []byte(strings.Repeat("export const answer = 42;\n", 100))
	css := []byte(strings.Repeat("body { margin: 0 }\n", 100))
	small := []byte("console.log(1)")
	png := bytes.Repeat([]byte{0x89, 'P', 'N', 'G'}, 1000)
	webFS := fstest.MapFS{
		"client/assets/app.js":   {Data: js},
		"client/assets/app.css":  {Data: css},
		"client/assets/small.js": {Data: small},
		"client/assets/logo.png": {Data: png},
	}
	h := mustNew(t, gosolid.WithDist(webFS))

	for name, want := range map[string][]byte{"app.js": js, "app.css": css} {
		for range 2 { // the second request comes from the cache
			rec := getWith(t, h, "/_client/assets/"+name, "Accept-Encoding", "gzip, deflate")
			hdr := rec.Header()
			if rec.Code != http.StatusOK || hdr.Get("Content-Encoding") != "gzip" {
				t.Fatalf("%s = %d, Content-Encoding %q", name, rec.Code, hdr.Get("Content-Encoding"))
			}
			if got := gunzip(t, rec.Body.Bytes()); got != string(want) {
				t.Errorf("%s gunzipped = %d bytes, want %d", name, len(got), len(want))
			}
			if rec.Body.Len() >= len(want) {
				t.Errorf("%s gzip = %d bytes, not smaller than %d", name, rec.Body.Len(), len(want))
			}
			if hdr.Get("ETag") != etagOf(want, "-gz") || hdr.Get("Vary") != "Accept-Encoding" {
				t.Errorf("%s ETag = %q, Vary = %q", name, hdr.Get("ETag"), hdr.Get("Vary"))
			}
		}
		rec := getWith(t, h, "/_client/assets/"+name, "Accept-Encoding", "gzip", "If-None-Match", etagOf(want, "-gz"))
		if rec.Code != http.StatusNotModified {
			t.Errorf("%s If-None-Match = %d", name, rec.Code)
		}
		// Brotli alone isn't made on the fly.
		rec = getWith(t, h, "/_client/assets/"+name, "Accept-Encoding", "br")
		if rec.Header().Get("Content-Encoding") != "" || !bytes.Equal(rec.Body.Bytes(), want) {
			t.Errorf("%s br = %q, %d bytes", name, rec.Header().Get("Content-Encoding"), rec.Body.Len())
		}
	}

	for name, want := range map[string][]byte{"small.js": small, "logo.png": png} {
		rec := getWith(t, h, "/_client/assets/"+name, "Accept-Encoding", "gzip")
		hdr := rec.Header()
		if rec.Code != http.StatusOK || hdr.Get("Content-Encoding") != "" || !bytes.Equal(rec.Body.Bytes(), want) {
			t.Errorf("%s = %d, Content-Encoding %q", name, rec.Code, hdr.Get("Content-Encoding"))
		}
		if hdr.Get("ETag") != etagOf(want, "") || hdr.Get("Vary") != "Accept-Encoding" {
			t.Errorf("%s ETag = %q, Vary = %q", name, hdr.Get("ETag"), hdr.Get("Vary"))
		}
	}
	if ct := getWith(t, h, "/_client/assets/logo.png", "Accept-Encoding", "gzip").Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("png Content-Type = %q", ct)
	}
}

func TestGzipRange(t *testing.T) {
	js := []byte(strings.Repeat("a", 4096))
	h := mustNew(t, gosolid.WithDist(fstest.MapFS{"client/app.js": {Data: js}}))
	full := getWith(t, h, "/_client/app.js", "Accept-Encoding", "gzip").Body.Bytes()
	rec := getWith(t, h, "/_client/app.js", "Accept-Encoding", "gzip", "Range", "bytes=0-3")
	if rec.Code != http.StatusPartialContent || !bytes.Equal(rec.Body.Bytes(), full[:4]) {
		t.Errorf("Range = %d %x, want the first bytes of the gzip body", rec.Code, rec.Body.Bytes())
	}
}

// Only the files the build lists as hashed are immutable, however a name looks.
func TestAssetCacheControl(t *testing.T) {
	const (
		immutable  = "public, max-age=31536000, immutable"
		revalidate = "public, max-age=0, must-revalidate"
		listFile   = "client/.vite/gosolid-assets.json"
	)
	list, err := os.ReadFile("../../contract/hashed-assets.json")
	if errors.Is(err, fs.ErrNotExist) {
		t.Skip("contract/hashed-assets.json not present")
	}
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"assets/main-BQDZ5bfZ.js":          immutable,
		"assets/main-Cy9EHmw3.css":         immutable,
		"assets/work-Dg_pHxeL.js":          immutable,
		"assets/a-jlzMyZOb.png":            immutable,
		"assets/dash-x_-Z9-_a.png":         immutable,
		"assets/long.0123456789abcdef.png": immutable,
		"assets/short-Ab3xYz.js":           immutable,
		// Copies from public/assets/.
		"assets/pub.svg":          revalidate,
		"assets/my-homepage.svg":  revalidate,
		"assets/pub-BQDZ5bfZ.svg": revalidate,
		"assets/fonts/inter.woff": revalidate,
		// Generated under names without a hash. Vite's manifest has the worker
		// in an assets array alone, with no name or src.
		"assets/user-settings.js":       revalidate,
		"assets/main-production.js":     revalidate,
		"assets/main-production.css":    revalidate,
		"assets/work-production.js":     revalidate,
		"assets/logo-production.png":    revalidate,
		"assets/data-production.bin":    revalidate,
		"assets/main.20261201.js":       revalidate,
		"assets/main.20261201.css":      revalidate,
		"assets/work.20261201.js":       revalidate,
		"assets/data.20261201.bin":      revalidate,
		"assets/main-BQDZ5bfZ.js.map":   revalidate,
		"assets/main-BQDZ5bfZ.js.other": revalidate,
		// Only assets/ is immutable, whatever the list says.
		"root-jlzMyZOb.png": revalidate,
		"plain.svg":         revalidate,
	}
	manifest := `{"src/main.ts":{"file":"assets/main-production.js","name":"main","src":"src/main.ts","isEntry":true,
"css":["assets/main-production.css"],"assets":["assets/user-settings.js","assets/work-production.js","assets/data.20261201.bin"]}}`
	webFS := fstest.MapFS{"client/.vite/manifest.json": {Data: []byte(manifest)}}
	none := map[string]string{}
	for name := range want {
		webFS["client/"+name] = &fstest.MapFile{Data: []byte(name)}
		none[name] = revalidate
	}
	check := func(t *testing.T, want map[string]string) {
		t.Helper()
		h := mustNew(t, gosolid.WithDist(webFS))
		for name, cache := range want {
			rec := getWith(t, h, "/_client/"+name)
			if got := rec.Header().Get("Cache-Control"); rec.Code != http.StatusOK || got != cache {
				t.Errorf("%s = %d, Cache-Control %q, want %q", name, rec.Code, got, cache)
			}
			rec = getWith(t, h, "/_client/"+name, "If-None-Match", etagOf([]byte(name), ""))
			if got := rec.Header().Get("Cache-Control"); rec.Code != http.StatusNotModified || got != cache {
				t.Errorf("%s If-None-Match = %d, Cache-Control %q, want 304 with %q", name, rec.Code, got, cache)
			}
		}
		for _, path := range []string{"/_client/.vite/gosolid-assets.json", "/.vite/gosolid-assets.json"} {
			if rec := getWith(t, h, path); rec.Code == http.StatusOK || strings.Contains(rec.Body.String(), "hashed") {
				t.Errorf("%s = %d %q, want it private", path, rec.Code, rec.Body.String())
			}
		}
	}

	t.Run("no list, as from an older plugin", func(t *testing.T) { check(t, none) })
	for name, data := range map[string]string{
		"listed":          string(list),
		"not JSON":        "SECRET",
		"another version": strings.Replace(string(list), `"version": 1`, `"version": 2`, 1),
		"another shape":   `{"version":1,"hashed":"assets/main-BQDZ5bfZ.js"}`,
	} {
		t.Run(name, func(t *testing.T) {
			webFS[listFile] = &fstest.MapFile{Data: []byte(data)}
			if name == "listed" {
				check(t, want)
			} else {
				check(t, none)
			}
		})
	}
}
