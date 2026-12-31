package gosolid_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func TestLimitsDefaults(t *testing.T) {
	want := gosolid.Limits{
		MaxURLLength:       8192,
		MaxQueryParams:     64,
		MaxViewsPerRequest: 8,
		MaxBodyBytes:       1 << 20,
		MaxJSONDepth:       32,
		DataTimeout:        15 * time.Second,
	}
	if got := gosolid.DefaultLimits(); got != want {
		t.Errorf("DefaultLimits = %+v", got)
	}
	if got := mustNew(t).Limits(); got != want {
		t.Errorf("New().Limits = %+v", got)
	}
	got := mustNew(t, gosolid.WithLimits(gosolid.Limits{MaxViewsPerRequest: 2})).Limits()
	want.MaxViewsPerRequest = 2
	if got != want {
		t.Errorf("one override = %+v", got)
	}
}

// countingRuntime counts renders so tests can prove a request never reached
// the runtime.
type countingRuntime struct{ fakeRuntime }

func newGuardedHandler(t *testing.T, opts ...gosolid.Option) (http.Handler, *countingRuntime) {
	t.Helper()
	rt := &countingRuntime{}
	app := mustNew(t, append([]gosolid.Option{gosolid.WithRuntime(rt)}, opts...)...)
	return app, rt
}

func TestIngressURLTooLong(t *testing.T) {
	h, rt := newGuardedHandler(t)
	target := "/" + strings.Repeat("a", 8192)
	if rec := serve(t, h, http.MethodGet, target); rec.Code != http.StatusRequestURITooLong {
		t.Errorf("long path = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodGet, "/x?q="+strings.Repeat("a", 9000)); rec.Code != http.StatusRequestURITooLong {
		t.Errorf("long query = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodGet, "/_data?path="+strings.Repeat("a", 9000)); rec.Code != http.StatusRequestURITooLong {
		t.Errorf("long /_data = %d", rec.Code)
	}
	if rt.got.URL != "" {
		t.Errorf("runtime ran for %q", rt.got.URL)
	}
	if rec := serve(t, h, http.MethodGet, "/"+strings.Repeat("a", 8190)); rec.Code != http.StatusOK {
		t.Errorf("URL at the limit = %d", rec.Code)
	}
}

// A page URL that loads in full also loads through /_data, which carries it
// escaped once more.
func TestDataURLBudgetMatchesPage(t *testing.T) {
	routes := gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(dataRoutes)}})
	page := func(length int, unit string) string {
		const base = "/plain?q="
		n := (length - len(base)) / len(unit)
		return base + strings.Repeat(unit, n) + strings.Repeat("a", length-len(base)-n*len(unit))
	}
	for _, limit := range []int{200, 8192} {
		h, _ := newGuardedHandler(t, routes, gosolid.WithLimits(gosolid.Limits{MaxURLLength: limit}))
		for _, unit := range []string{"a", "%C3%A9", "+", "%25"} {
			for _, tc := range []struct{ length, want int }{
				{limit - 10, http.StatusOK},
				{limit, http.StatusOK},
				{limit + 1, http.StatusRequestURITooLong},
			} {
				target := page(tc.length, unit)
				if rec := serve(t, h, http.MethodGet, target); rec.Code != tc.want {
					t.Errorf("limit %d, %d bytes of %q: page = %d, want %d", limit, tc.length, unit, rec.Code, tc.want)
				}
				if rec := serve(t, h, http.MethodGet, "/_data?path="+url.QueryEscape(target)+"&skip=0"); rec.Code != tc.want {
					t.Errorf("limit %d, %d bytes of %q: /_data = %d, want %d", limit, tc.length, unit, rec.Code, tc.want)
				}
			}
		}
	}
}

func TestDataURLRestIsLimited(t *testing.T) {
	h, _ := newGuardedHandler(t)
	long := strings.Repeat("a", 8193)
	for _, target := range []string{
		"/_data?path=/&skip=" + long,
		"/_data?path=/&path=" + long,
		"/_data?other=" + long,
		"/_data?path=" + strings.Repeat("%", 8193),
		"/_data?path=" + strings.Repeat("%61", 8193),
		"/_data?path=" + strings.Repeat("%61", 100_000),
	} {
		// Built by hand: NewRequest refuses a bad escape.
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/_data", http.NoBody)
		r.URL.RawQuery = strings.TrimPrefix(target, "/_data?")
		r.RequestURI = target
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		if rec.Code != http.StatusRequestURITooLong {
			t.Errorf("%.40s... (%d bytes) = %d, want 414", target, len(target), rec.Code)
		}
	}
}

func TestIngressQueryParamBomb(t *testing.T) {
	h, rt := newGuardedHandler(t)
	var q []string
	for i := range 100 {
		q = append(q, fmt.Sprintf("k%d=v", i))
	}
	for _, sep := range []string{"&", ";"} {
		if rec := serve(t, h, http.MethodGet, "/x?"+strings.Join(q, sep)); rec.Code != http.StatusBadRequest {
			t.Errorf("100 params joined by %q = %d", sep, rec.Code)
		}
	}
	if rt.got.URL != "" {
		t.Errorf("runtime ran for %q", rt.got.URL)
	}
	// Empty pairs don't count, and 64 params is still fine.
	if rec := serve(t, h, http.MethodGet, "/x?"+strings.Join(q[:64], "&")+"&&&"); rec.Code != http.StatusOK {
		t.Errorf("64 params = %d", rec.Code)
	}
	h, _ = newGuardedHandler(t, gosolid.WithLimits(gosolid.Limits{MaxQueryParams: 2}))
	if rec := serve(t, h, http.MethodGet, "/x?a=1&b=2&c=3"); rec.Code != http.StatusBadRequest {
		t.Errorf("custom limit = %d", rec.Code)
	}
}

func TestNosniffHeaders(t *testing.T) {
	webFS := fstest.MapFS{"client/client.js": {Data: []byte("x")}}
	h := mustNew(t, gosolid.WithDist(webFS))
	for _, target := range []string{"/_data?path=/", "/_client/client.js", "/_client/missing.js"} {
		if got := serve(t, h, http.MethodGet, target).Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%s: X-Content-Type-Options = %q", target, got)
		}
	}
}

func TestDecodeStrictJSON(t *testing.T) {
	type in struct {
		A any `json:"a"`
	}
	nest := func(n int) string { return strings.Repeat("[", n) + strings.Repeat("]", n) }
	lim := gosolid.DefaultLimits()
	tests := []struct {
		name, body string
		want       error // nil means any error
		ok         bool
	}{
		{name: "plain", body: `{"a":1}`, ok: true},
		{name: "depth 32", body: `{"a":` + nest(31) + `}`, ok: true},
		{name: "brackets in strings", body: `{"a":"` + strings.Repeat("[", 100) + `\"["}`, ok: true},
		{name: "depth 33", body: `{"a":` + nest(32) + `}`, want: gosolid.ErrJSONTooDeep},
		{name: "depth 1000", body: nest(1000), want: gosolid.ErrJSONTooDeep},
		{name: "depth 1000 objects", body: strings.Repeat(`{"a":`, 1000) + "1" + strings.Repeat("}", 1000), want: gosolid.ErrJSONTooDeep},
		{name: "oversized", body: `{"a":"` + strings.Repeat("x", 1<<20) + `"}`, want: gosolid.ErrBodyTooLarge},
		{name: "unknown field", body: `{"a":1,"b":2}`},
		{name: "trailing object", body: `{}{}`},
		{name: "trailing bracket", body: `{} ]`},
		{name: "trailing garbage", body: `{"a":1} x`},
		{name: "empty", body: ``},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var v in
			err := gosolid.DecodeStrictJSON(strings.NewReader(tt.body), &v, lim)
			switch {
			case tt.ok && err != nil:
				t.Errorf("err = %v", err)
			case !tt.ok && err == nil:
				t.Error("decoded, want error")
			case tt.want != nil && !errors.Is(err, tt.want):
				t.Errorf("err = %v, want %v", err, tt.want)
			}
		})
	}
}

func TestCallEnforcesLimits(t *testing.T) {
	app := newTestApp(t, gosolid.WithLimits(gosolid.Limits{MaxBodyBytes: 64}))
	ctx := t.Context()
	cases := map[string]string{
		"too deep":  strings.Repeat("[", 40) + strings.Repeat("]", 40),
		"too large": `{"id":"` + strings.Repeat("x", 100) + `"}`,
		"trailing":  `{"id":"m1"}{}`,
	}
	for name, input := range cases {
		if _, err := app.Call(ctx, "machine.get", []byte(input)); !errors.Is(err, gosolid.ErrBadInput) {
			t.Errorf("Call %s: err = %v", name, err)
		}
		r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)
		if _, err := app.RunMiddleware(ctx, "auth", r, []byte(input)); !errors.Is(err, gosolid.ErrBadInput) {
			t.Errorf("RunMiddleware %s: err = %v", name, err)
		}
	}
}

func TestValidatePath(t *testing.T) {
	good := map[string]string{
		"/":             "/",
		"/machines/m1":  "/machines/m1",
		"/a/./b//c/":    "/a/b/c/",
		"/a%20b":        "/a%20b",
		"/files/x.y.z":  "/files/x.y.z",
		"/a/..b/c":      "/a/..b/c",
		"/%E2%9C%93/ok": "/%E2%9C%93/ok",
	}
	for raw, want := range good {
		if got, err := gosolid.ValidatePath(raw); err != nil || got != want {
			t.Errorf("ValidatePath(%q) = %q, %v; want %q", raw, got, err, want)
		}
	}
	bad := []string{
		"",
		"machines",
		"//evil.com",
		"/\\evil",
		"/a\\b",
		"/%2e%2e/secret",
		"/%2E%2E/secret",
		"/a/%2e%2e",
		"/a/../b",
		"/..",
		"/a\x00b",
		"/a%00b",
		"/a\r\nSet-Cookie: x",
		"/a%0d%0ab",
		"/a\x7f",
		"/a%5Cb",
		"/%2f%2fevil.com",
		// Found by FuzzValidatePath: cleaning drops "." and leaves
		// "/%2fevil", which unescapes to "//evil".
		"/./%2fevil",
		"/.//%2f/evil",
		"/a%zz",
		"/a%",
		"/a?b",
		"/a#b",
	}
	for _, raw := range bad {
		if got, err := gosolid.ValidatePath(raw); !errors.Is(err, gosolid.ErrBadPath) {
			t.Errorf("ValidatePath(%q) = %q, %v; want ErrBadPath", raw, got, err)
		}
	}
}

func TestRedirectSafety(t *testing.T) {
	for _, loc := range []string{"/", "/login?next=/machines/m1", "/a#frag", "/a/b?x=https://evil.com"} {
		var re *gosolid.RedirectError
		if err := gosolid.Redirect(loc); !errors.As(err, &re) || re.Location != loc {
			t.Errorf("Redirect(%q): %v", loc, err)
		}
	}
	for _, loc := range []string{
		"//evil.com",
		"/\\evil.com",
		"\\\\evil.com",
		"javascript:alert(1)",
		"https://evil.com",
		"evil.com",
		"/a\r\nSet-Cookie: x=1",
		"/a\nb",
		"/a\tb",
		"/\x00",
	} {
		if err := gosolid.Redirect(loc); !errors.Is(err, gosolid.ErrBadRedirect) {
			t.Errorf("Redirect(%q): err = %v, want ErrBadRedirect", loc, err)
		}
	}

	for _, u := range []string{"https://idp.example.com/auth", "http://localhost:8080/cb?state=x"} {
		var re *gosolid.RedirectError
		if err := gosolid.ExternalRedirect(u); !errors.As(err, &re) || re.Location != u || !re.External {
			t.Errorf("ExternalRedirect(%q): %v", u, err)
		}
	}
	for _, u := range []string{
		"javascript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"//evil.com",
		"/local",
		"https://",
		"https:///path",
		"https://user:pass@evil.com/",
		"https://idp.example.com/\r\nX: y",
		"ftp://example.com",
		"",
	} {
		if err := gosolid.ExternalRedirect(u); !errors.Is(err, gosolid.ErrBadRedirect) {
			t.Errorf("ExternalRedirect(%q): err = %v, want ErrBadRedirect", u, err)
		}
	}
}

func TestMiddlewareRejectsOpenRedirect(t *testing.T) {
	app := mustNew(t)
	app.Use("bad", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ struct{}) (struct{}, gosolid.NoClient, error) {
		return struct{}{}, gosolid.NoClient{}, gosolid.Redirect(r.URL.Query().Get("next"))
	}))
	app.Use("idp", gosolid.NewMiddleware(func(context.Context, *http.Request, struct{}) (struct{}, gosolid.NoClient, error) {
		return struct{}{}, gosolid.NoClient{}, gosolid.ExternalRedirect("https://idp.example.com/auth")
	}))
	ctx := t.Context()
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/?next=//evil.com", http.NoBody)
	var re *gosolid.RedirectError
	if _, err := app.RunMiddleware(ctx, "bad", r, nil); !errors.Is(err, gosolid.ErrBadRedirect) || errors.As(err, &re) {
		t.Errorf("open redirect: err = %v", err)
	}
	_, err := app.RunMiddleware(ctx, "idp", r, nil)
	if !errors.As(err, &re) || !re.External || re.Location != "https://idp.example.com/auth" {
		t.Errorf("external redirect: err = %v", err)
	}
}

func TestViewAmplification(t *testing.T) {
	views := func(n int) []gosolid.ViewRequest {
		out := make([]gosolid.ViewRequest, n)
		for i := range out {
			out[i] = gosolid.ViewRequest{Name: fmt.Sprintf("v%d", i), Path: "/x"}
		}
		return out
	}
	lim := gosolid.DefaultLimits()
	if err := gosolid.ValidateViews(views(8), lim); err != nil {
		t.Errorf("8 views: %v", err)
	}
	if err := gosolid.ValidateViews(views(9), lim); !errors.Is(err, gosolid.ErrTooManyViews) {
		t.Errorf("9 views: %v", err)
	}
	if err := gosolid.ValidateViews([]gosolid.ViewRequest{{Name: "peek", Path: "//evil.com"}}, lim); !errors.Is(err, gosolid.ErrBadPath) {
		t.Errorf("bad view path: %v", err)
	}

	// Through the handler: a resolver that turns every ?p= into a view.
	rt := &countingRuntime{}
	app := mustNew(t, gosolid.WithRuntime(rt))
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		out := []gosolid.ViewRequest{{Name: "page", Path: r.URL.Path}}
		for _, p := range r.URL.Query()["p"] {
			out = append(out, gosolid.ViewRequest{Name: "peek", Path: p})
		}
		return out
	})
	h := app
	if rec := serve(t, h, http.MethodGet, "/x?"+strings.Repeat("p=/y&", 20)); rec.Code != http.StatusBadRequest {
		t.Errorf("21 views = %d", rec.Code)
	}
	if rec := serve(t, h, http.MethodGet, "/x?p=/%2e%2e/secret"); rec.Code != http.StatusBadRequest {
		t.Errorf("traversal view = %d", rec.Code)
	}
	if rt.got.URL != "" {
		t.Errorf("runtime ran for %q", rt.got.URL)
	}
	if rec := serve(t, h, http.MethodGet, "/x?p=/y"); rec.Code != http.StatusOK || len(rt.got.Views) != 2 {
		t.Errorf("2 views = %d %+v", rec.Code, rt.got.Views)
	}
}
