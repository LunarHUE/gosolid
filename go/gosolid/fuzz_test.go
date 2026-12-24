package gosolid_test

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"
	"unicode"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Run one target at a time, for example:
//
//	go test -run='^$' -fuzz='^FuzzValidatePath$' -fuzztime=15s ./gosolid
//
// Without -fuzz, go test runs each target once per seed below.

// fuzzRoutes has a param route, a catch-all, layouts with their own data,
// {"$search": ...} inputs and a not-found route.
const fuzzRoutes = `{"version":1,"routes":[
  {"id":"index","path":"/","params":[],"module":"i","layouts":["l0"],"meta":{},
   "data":{"home":{"capability":"echo"},"$layout[0].nav":{"capability":"echo","input":{"page":{"$search":"page"}}}}},
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":["l0","l1"],"meta":{},
   "data":{"summary":{"capability":"echo","input":{"id":{"$param":"id"},"tab":{"$search":"tab"}}},
           "$layout[0].nav":{"capability":"echo"},"$layout[1].org":{"capability":"echo","input":[{"$param":"id"}]}}},
  {"id":"docs","path":"/docs/{rest...}","params":["rest"],"module":"d","layouts":[],"meta":{},
   "data":{"page":{"capability":"echo","input":{"rest":{"$param":"rest"}}}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{},"data":{}}
]}`

func fuzzMatcher(f *testing.F) *gosolid.Matcher {
	f.Helper()
	m, err := gosolid.ParseRouteManifest([]byte(fuzzRoutes))
	if err != nil {
		f.Fatal(err)
	}
	mx, err := gosolid.NewMatcher(*m)
	if err != nil {
		f.Fatal(err)
	}
	return mx
}

func FuzzParseRouteManifest(f *testing.F) {
	if b, err := os.ReadFile("testdata/routes.json"); err == nil {
		f.Add(b)
	}
	for _, s := range []string{
		fuzzRoutes,
		`{"version":1,"routes":[]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":["l"],"meta":{},"data":{"$layout[0].x":{"capability":"c"}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":[],"meta":{},"data":{"$layout[0].x":{"capability":"c"}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":["l"],"meta":{},"data":{"$layout[99999999999999999999].x":{"capability":"c"}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":["l"],"meta":{},"data":{"$layout[-1].x":{"capability":"c"}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":["l"],"meta":{},"data":{"$layout[00].x":{"capability":"c"}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{id}","params":["id"],"module":"m","layouts":[],"meta":{},"data":{"x":{"capability":"c","input":{"a":[{"$param":"id"},{"$search":"q"},{"$param":"id","x":1}]}}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":[],"meta":{},"data":{"x":{"capability":"c","input":{"$param":"nope"}}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":[],"meta":{},"data":{"x":{"capability":"c","input":{"$search":""}}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{a}/{a}","params":["a","a"],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{x...}/y","params":["x"],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{$}","params":[],"module":"m","layouts":[],"meta":{},"data":{}},{"id":"b","path":"/","params":[],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"GET /x","params":[],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{","params":[],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{}","params":[""],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/{a b}","params":["a b"],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/x/../y","params":[],"module":"m","layouts":[],"meta":{},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"not-found","path":"/{id}","params":["id"],"module":"m","layouts":[],"meta":{},"data":{"x":{"capability":"c","input":{"$param":"id"}}}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":[],"meta":{"$bad":1},"data":{}}]}`,
		`{"version":1,"routes":[{"id":"a","path":"/","params":[],"module":"m","layouts":[],"meta":{},"data":{"x":{"capability":"c","input":` +
			strings.Repeat("[", 5000) + strings.Repeat("]", 5000) + `}}}]}`,
		`{"version":2}`,
		`{"version":1,"routes":[],"extra":1}`,
		`{"version":1,"routes":[]} {}`,
		"\x00",
	} {
		f.Add([]byte(s))
	}

	f.Fuzz(func(t *testing.T, b []byte) {
		m, err := gosolid.ParseRouteManifest(b)
		if err != nil {
			if m != nil {
				t.Fatalf("ParseRouteManifest returned a manifest and an error: %v", err)
			}
			return
		}
		mx, err := gosolid.NewMatcher(*m)
		if err != nil {
			return
		}
		for _, r := range m.Routes {
			_, _, _ = mx.MatchQuery(r.Path, url.Values{"q": {"1"}})
		}
		_, _, _ = mx.Match("/")
		_, _ = mx.NotFound()
	})
}

func FuzzValidatePath(f *testing.F) {
	for _, s := range []string{
		"/", "/machines/m1", "/machines/m%2F1", "/docs/a/b/c/", "/a/./b//c",
		"", "machines", "//evil.com", "/\\evil.com", "/%2fevil.com", "/%2F%2Fevil.com",
		"/a/../b", "/a/%2e%2e/b", "/a/%2E%2e", "/%252e%252e/x", "/a/%252f", "/.%2e/x",
		"/a\x00b", "/a%00b", "/a\r\nb", "/a%0d%0aLocation:x", "/a\x7f", "/a%7f",
		"/a?b", "/a#b", "/a%3fb", "/a%23b", "/%", "/%zz", "/%e2%80%ae", "/ ",
		"/%5c%5cevil.com", "/./%2fevil", "/%2e/%2fevil", "/" + strings.Repeat("a/", 2000),
	} {
		f.Add(s, "page=2&tab=logs")
	}
	f.Add("/machines/m1", "tab=%00&tab=x;y")
	mx := fuzzMatcher(f)

	f.Fuzz(func(t *testing.T, raw, rawQuery string) {
		clean, err := gosolid.ValidatePath(raw)
		if err == nil {
			checkSafePath(t, raw, clean)
			again, err := gosolid.ValidatePath(clean)
			if err != nil || again != clean {
				t.Fatalf("ValidatePath(%q) = %q, but ValidatePath of that = %q, %v", raw, clean, again, err)
			}
		} else if !errors.Is(err, gosolid.ErrBadPath) {
			t.Fatalf("ValidatePath(%q): error %v doesn't wrap ErrBadPath", raw, err)
		}

		query, _ := url.ParseQuery(rawQuery)
		rm, ok, merr := mx.MatchQuery(raw, query)
		if err != nil {
			if merr == nil || !errors.Is(merr, gosolid.ErrBadPath) {
				t.Fatalf("MatchQuery(%q) = %v, but ValidatePath rejected it: %v", raw, merr, err)
			}
			return
		}
		if merr != nil {
			t.Fatalf("MatchQuery(%q): %v", raw, merr)
		}
		if ok && rm.Params == nil {
			t.Fatalf("MatchQuery(%q): nil params", raw)
		}
		_, _, _ = mx.Match(raw)
	})
}

// checkSafePath fails t unless clean, which ValidatePath returned for raw,
// is a same-origin path both as written and unescaped.
func checkSafePath(t *testing.T, raw, clean string) {
	t.Helper()
	dec, err := url.PathUnescape(clean)
	if err != nil {
		t.Fatalf("ValidatePath(%q) = %q, which doesn't unescape: %v", raw, clean, err)
	}
	for _, p := range []string{clean, dec} {
		switch {
		case !strings.HasPrefix(p, "/"):
			t.Fatalf("ValidatePath(%q) = %q: %q doesn't start with /", raw, clean, p)
		case strings.HasPrefix(p, "//"):
			t.Fatalf("ValidatePath(%q) = %q: %q is scheme-relative", raw, clean, p)
		case strings.Contains(p, "\\"):
			t.Fatalf("ValidatePath(%q) = %q: %q has a backslash", raw, clean, p)
		case strings.ContainsFunc(p, func(r rune) bool { return r < 0x20 || r == 0x7f }):
			t.Fatalf("ValidatePath(%q) = %q: %q has a control character", raw, clean, p)
		}
		for seg := range strings.SplitSeq(p, "/") {
			if seg == ".." {
				t.Fatalf("ValidatePath(%q) = %q: %q has a .. segment", raw, clean, p)
			}
		}
	}
	if strings.ContainsAny(clean, "?#") {
		t.Fatalf("ValidatePath(%q) = %q has a query or fragment", raw, clean)
	}
	if u, err := url.Parse(clean); err != nil || u.Scheme != "" || u.Host != "" {
		t.Fatalf("ValidatePath(%q) = %q parses as %+v, %v", raw, clean, u, err)
	}
}

// fuzzRequest builds a GET request without httptest.NewRequest, which
// panics on a target it can't parse.
func fuzzRequest(ctx context.Context, u *url.URL, header http.Header) *http.Request {
	r := (&http.Request{
		Method:     http.MethodGet,
		URL:        u,
		Proto:      "HTTP/1.1",
		ProtoMajor: 1,
		ProtoMinor: 1,
		Header:     header,
		Host:       "example.com",
		RemoteAddr: "192.0.2.1:1234",
		Body:       http.NoBody,
	}).WithContext(ctx)
	r.RequestURI = u.RequestURI()
	return r
}

func FuzzDataRequest(f *testing.F) {
	for _, s := range []struct{ path, skip, extra string }{
		{"/", "", ""},
		{"/", "0", ""},
		{"/machines/m1?tab=logs", "0,1", ""},
		{"/machines/m1", "1,0,1", ""},
		{"/docs/a/b/c", "", "x=1"},
		{"/nope", "", ""},
		{"/machines/m1", strings.Repeat("0,", 3000) + "0", ""},
		{"/machines/m1", strings.Repeat(",", 4000), ""},
		{"/machines/m1", "99999999999999999999999", ""},
		{"/machines/m1", "-1", ""},
		{"/machines/m1", "01", ""},
		{"/machines/m1", "+1", ""},
		{"/machines/m1", "2147483648,9223372036854775807", ""},
		{"/machines/%2e%2e", "", ""},
		{"//evil.com", "", ""},
		{"/machines/m1?#", "", ""},
		{"/machines/m1?tab=%00", "", ""},
		{"/?" + strings.Repeat("a=1&", 100), "", ""},
		{"/", "", "path=/x"},
		{"/", "", "skip=0"},
		{"/", "", "%zz"},
		{"/", "", strings.Repeat("&", 200)},
		{"/docs/", "", ""},
	} {
		f.Add(s.path, s.skip, s.extra)
	}

	app := mustNew(f,
		gosolid.WithBuildID("fuzz"),
		gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(fuzzRoutes)}}),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
		gosolid.WithLimits(gosolid.Limits{DataTimeout: 2 * time.Second}),
	)
	app.Handle("echo", gosolid.NewLoader(func(_ context.Context, in any) (any, error) {
		return in, nil
	}))
	m, err := gosolid.ParseRouteManifest([]byte(fuzzRoutes))
	if err != nil {
		f.Fatal(err)
	}

	f.Fuzz(func(t *testing.T, path, skip, extra string) {
		q := "path=" + url.QueryEscape(path) + "&skip=" + url.QueryEscape(skip)
		if extra != "" {
			q += "&" + extra
		}
		r := fuzzRequest(t.Context(), &url.URL{Path: gosolid.DataPath, RawQuery: q}, http.Header{})
		rec := httptest.NewRecorder()
		start := time.Now()
		app.ServeHTTP(rec, r)
		if d := time.Since(start); d > time.Second {
			t.Fatalf("/_data?%s took %v", q, d)
		}
		switch rec.Code {
		case http.StatusOK, http.StatusNotFound:
		case http.StatusBadRequest, http.StatusRequestURITooLong:
			return
		default:
			t.Fatalf("/_data?%s = %d %q", q, rec.Code, rec.Body.String())
		}
		if !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/x-ndjson") {
			if rec.Code == http.StatusNotFound {
				return
			}
			t.Fatalf("/_data?%s: Content-Type %q", q, rec.Header().Get("Content-Type"))
		}
		frames, err := gosolid.ParseDataStream(rec.Body)
		if err != nil {
			t.Fatalf("/_data?%s: %v", q, err)
		}
		if skip == "" {
			if err := m.CheckStream(frames); err != nil {
				t.Fatalf("/_data?%s: %v", q, err)
			}
		}
	})
}

// fuzzDist is a build whose client directory holds files that must stay
// private: dotfiles, the Vite manifest, and a public/ directory and
// server files outside client/.
var fuzzDist = fstest.MapFS{
	"routes.json":                      {Data: []byte(`{"version":1,"routes":[{"id":"about","path":"/about","params":[],"module":"a","layouts":[],"meta":{},"data":{}}]}`)},
	"ssr.js":                           {Data: []byte("SECRET-ssr")},
	"public/robots.txt":                {Data: []byte("SECRET-public")},
	"public/.gitkeep":                  {Data: []byte("SECRET-public-gitkeep")},
	".gitkeep":                         {Data: []byte("SECRET-root-gitkeep")},
	"client/.gitkeep":                  {Data: []byte("SECRET-gitkeep")},
	"client/.env":                      {Data: []byte("SECRET-env")},
	"client/.vite/manifest.json":       {Data: []byte("SECRET-manifest")},
	"client/.vite/gosolid-assets.json": {Data: []byte("SECRET-assets")},
	"client/sub/.hidden":               {Data: []byte("SECRET-hidden")},
	"client/index.html":                {Data: []byte("<html>index")},
	"client/favicon.ico":               {Data: []byte{0, 0, 1, 0}},
	"client/robots.txt":                {Data: []byte("User-agent: *")},
	"client/about":                     {Data: []byte("static about")},
	"client/assets/app-X1.js":          {Data: []byte(strings.Repeat("console.log('app');\n", 200))},
	"client/assets/app-X1.js.br":       {Data: []byte("brotli bytes")},
	"client/assets/app-X1.js.gz":       {Data: gzipBytes(strings.Repeat("console.log('app');\n", 200))},
	"client/assets/style-X2.css":       {Data: []byte(strings.Repeat("body{margin:0}\n", 200))},
	"client/assets/tiny-X3.js":         {Data: []byte("1")},
	"client/assets/sub/deep-X4.js":     {Data: []byte("deep")},
}

func gzipBytes(s string) []byte {
	var b bytes.Buffer
	zw := gzip.NewWriter(&b)
	_, _ = zw.Write([]byte(s))
	_ = zw.Close()
	return b.Bytes()
}

func FuzzAssetServe(f *testing.F) {
	for _, p := range []string{
		"/_client/assets/app-X1.js", "/_client/assets/style-X2.css", "/_client/assets/tiny-X3.js",
		"/_client/assets/app-X1.js.br", "/_client/assets/sub/deep-X4.js", "/_client/robots.txt",
		"/_client/.gitkeep", "/_client/.env", "/_client/.vite/manifest.json", "/_client/sub/.hidden",
		"/_client/../ssr.js", "/_client/assets/../../ssr.js", "/_client/..%2fssr.js", "/_client//ssr.js",
		"/_client/", "/_client", "/_client/assets", "/_client/assets/", "/_client/\x00", "/_client/a\\b",
		"/.gitkeep", "/.vite/manifest.json", "/favicon.ico", "/robots.txt", "/about", "/index.html",
		"/public/robots.txt", "/ssr.js", "/routes.json", "/sub/.hidden", "/../ssr.js",
	} {
		f.Add(p, "gzip, br", "")
	}
	f.Add("/_client/assets/app-X1.js", "br;q=0, gzip;q=0.5, *;q=0", `"x"`)
	f.Add("/_client/assets/style-X2.css", "x-gzip;q=1e400", "*")
	f.Add("/_client/assets/style-X2.css", strings.Repeat("gzip;q=1,", 500), `W/"a", "b"`)
	f.Add("/favicon.ico", ";;;,,,=;q=", strings.Repeat(`"a",`, 500))

	app := mustNew(f,
		gosolid.WithDist(fuzzDist),
		gosolid.WithRuntime(&pageRuntime{}),
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.DiscardHandler, DisableRequestLogs: true}),
	)

	f.Fuzz(func(t *testing.T, path, acceptEncoding, ifNoneMatch string) {
		h := http.Header{}
		if acceptEncoding != "" {
			h.Set("Accept-Encoding", acceptEncoding)
		}
		if ifNoneMatch != "" {
			h.Set("If-None-Match", ifNoneMatch)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, fuzzRequest(t.Context(), &url.URL{Path: path}, h))

		body := rec.Body.Bytes()
		if rec.Header().Get("Content-Encoding") == "gzip" && rec.Code == http.StatusOK {
			zr, err := gzip.NewReader(bytes.NewReader(body))
			if err != nil {
				t.Fatalf("%q: bad gzip body: %v", path, err)
			}
			if body, err = io.ReadAll(zr); err != nil {
				t.Fatalf("%q: bad gzip body: %v", path, err)
			}
		}
		if bytes.Contains(body, []byte("SECRET")) {
			t.Fatalf("%q served a private file: %d %q", path, rec.Code, body)
		}
		if name, ok := strings.CutPrefix(path, gosolid.ClientPrefix); ok && rec.Code == http.StatusOK {
			for seg := range strings.SplitSeq(name, "/") {
				if strings.HasPrefix(seg, ".") {
					t.Fatalf("%q: served a dot path: %q", path, body)
				}
			}
		}
		if path == "/_client/.gitkeep" && rec.Code != http.StatusNotFound {
			t.Fatalf("%q = %d, want 404", path, rec.Code)
		}
		if strings.ContainsFunc(rec.Header().Get("ETag"), unicode.IsControl) {
			t.Fatalf("%q: ETag %q", path, rec.Header().Get("ETag"))
		}
	})
}
