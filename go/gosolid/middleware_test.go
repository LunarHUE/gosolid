package gosolid_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type tagRule struct {
	Tag string `json:"tag"`
}

func TestMiddlewareChainOrderAndContext(t *testing.T) {
	var ran []string
	outer := gosolid.NewMiddleware(func(_ context.Context, _ *http.Request, rule tagRule) (string, error) {
		ran = append(ran, "outer")
		return "outer:" + rule.Tag, nil
	})
	group := gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, rule tagRule) (string, error) {
		ran = append(ran, "group")
		prev, ok := outer.FromContext(ctx)
		if !ok {
			t.Error("group: outer value missing")
		}
		return prev + "|group:" + rule.Tag, nil
	})
	page := gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, _ tagRule) (string, error) {
		ran = append(ran, "page")
		prev, _ := group.FromContext(ctx)
		return prev + "|page:" + r.PathValue("org") + "/" + r.PathValue("id"), nil
	})

	app := mustNew(t)
	app.Use("zouter", outer) // sorts last alphabetically but runs first
	app.Use("group", group)
	app.Use("apage", page)
	var loaderSaw string
	app.Handle("machine.get", gosolid.NewLoader(func(ctx context.Context, in machineInput) (machine, error) {
		loaderSaw, _ = page.FromContext(ctx)
		return machine{ID: in.ID}, nil
	}))

	rt := route("machine", "/orgs/{org}/machines/{id}", "org", "id")
	rt.Layouts = []string{"root", "authed"}
	rt.Meta = map[string]json.RawMessage{"apage": json.RawMessage(`{}`)}
	mx := mustMatcher(t, manifest(rt),
		gosolid.LayoutMeta("root", map[string]json.RawMessage{"zouter": json.RawMessage(`{"tag":"r"}`)}),
		gosolid.LayoutMeta("authed", map[string]json.RawMessage{"group": json.RawMessage(`{"tag":"g"}`)}),
	)
	match, ok, err := mx.Match("/orgs/acme/machines/m%201")
	if err != nil || !ok {
		t.Fatalf("Match = %v %v", ok, err)
	}

	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/orgs/acme/machines/m%201", http.NoBody)
	res, err := app.RunMiddlewareChain(t.Context(), r, match)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"outer", "group", "page"}; !slices.Equal(ran, want) {
		t.Errorf("ran %v, want %v", ran, want)
	}
	const want = "outer:r|group:g|page:acme/m 1"
	if got, _ := page.FromContext(res.Ctx); got != want {
		t.Errorf("page value = %q, want %q", got, want)
	}
	if r.PathValue("id") != "" {
		t.Error("chain set path values on the caller's request")
	}
	if _, err := app.Call(res.Ctx, "machine.get", json.RawMessage(`{"id":"m1"}`)); err != nil {
		t.Fatal(err)
	}
	if loaderSaw != want {
		t.Errorf("loader saw %q, want %q", loaderSaw, want)
	}
	if got := mustString(res.Context); got != `{"apage":"`+want+`","group":"outer:r|group:g","zouter":"outer:r"}` {
		t.Errorf("Context = %s", got)
	}
}

func TestMiddlewareChainEmptyMeta(t *testing.T) {
	app := mustNew(t)
	match, _, err := mustMatcher(t, manifest(route("index", "/"))).Match("/")
	if err != nil {
		t.Fatal(err)
	}
	res, err := app.RunMiddlewareChain(t.Context(), httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", http.NoBody), match)
	if err != nil || res.Ctx != t.Context() || res.Context == nil || len(res.Context) != 0 {
		t.Errorf("RunMiddlewareChain = %+v, %v", res, err)
	}
}

type guardRule struct {
	Mode string `json:"mode"`
}

// guardMW stops the request in the way rule.Mode names.
var guardMW = gosolid.NewMiddleware(func(_ context.Context, _ *http.Request, rule guardRule) (string, error) {
	switch rule.Mode {
	case "redirect":
		return "", gosolid.Redirect("/login")
	case "external":
		return "", gosolid.ExternalRedirect("https://id.example.com/authorize")
	case "status":
		return "", gosolid.Status(http.StatusForbidden)
	case "hand-built-redirect":
		return "", &gosolid.RedirectError{Location: "//evil.com"}
	case "hand-built-status":
		return "", &gosolid.StatusError{Code: http.StatusOK}
	case "fail":
		return "", errors.New("database down")
	}
	return "ok", nil
})

func TestMiddlewareChainShortCircuits(t *testing.T) {
	tests := []struct {
		name  string
		meta  map[string]json.RawMessage
		check func(error) bool
	}{
		{"redirect", guard(`{"mode":"redirect"}`), func(err error) bool {
			var re *gosolid.RedirectError
			return errors.As(err, &re) && re.Location == "/login" && !re.External
		}},
		{"external redirect", guard(`{"mode":"external"}`), func(err error) bool {
			var re *gosolid.RedirectError
			return errors.As(err, &re) && re.External && re.Location == "https://id.example.com/authorize"
		}},
		{"status", guard(`{"mode":"status"}`), func(err error) bool {
			var se *gosolid.StatusError
			return errors.As(err, &se) && se.Code == http.StatusForbidden
		}},
		{"hand-built open redirect", guard(`{"mode":"hand-built-redirect"}`), func(err error) bool {
			var re *gosolid.RedirectError
			return errors.Is(err, gosolid.ErrBadRedirect) && !errors.As(err, &re)
		}},
		{"hand-built bad status", guard(`{"mode":"hand-built-status"}`), func(err error) bool {
			var se *gosolid.StatusError
			return errors.Is(err, gosolid.ErrBadStatus) && !errors.As(err, &se)
		}},
		{"plain error", guard(`{"mode":"fail"}`), func(err error) bool {
			var re *gosolid.RedirectError
			var se *gosolid.StatusError
			return err != nil && !errors.As(err, &re) && !errors.As(err, &se)
		}},
		{"rule of the wrong type", guard(`{"mode":1}`), isBadInput},
		{"rule with an unknown field", guard(`{"mode":"ok","admin":true}`), isBadInput},
		{"rule with trailing data", guard(`{"mode":"ok"} {}`), isBadInput},
		{"rule nested too deep", guard(strings.Repeat("[", 40) + strings.Repeat("]", 40)), isBadInput},
		{"unregistered key", map[string]json.RawMessage{"grd": json.RawMessage(`{}`)}, isUnknown},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			afterRan := false
			app := mustNew(t)
			app.Use("guard", guardMW)
			app.Use("after", gosolid.NewMiddleware(func(context.Context, *http.Request, struct{}) (string, error) {
				afterRan = true
				return "", nil
			}))
			// The rule under test sits on the layout, so it runs before
			// "after" on the page.
			rt := route("page", "/p")
			rt.Layouts = []string{"layout"}
			rt.Meta = map[string]json.RawMessage{"after": json.RawMessage(`{}`)}
			mx := mustMatcher(t, manifest(rt), gosolid.LayoutMeta("layout", tc.meta))
			match, _, err := mx.Match("/p")
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/p", http.NoBody)
			res, err := app.RunMiddlewareChain(t.Context(), r, match)
			if !tc.check(err) {
				t.Errorf("err = %v", err)
			}
			if afterRan {
				t.Error("chain kept going after the stop")
			}
			if res.Ctx != nil || res.Context != nil {
				t.Errorf("stopped chain returned %+v", res)
			}
		})
	}
}

func guard(rule string) map[string]json.RawMessage {
	return map[string]json.RawMessage{"guard": json.RawMessage(rule)}
}

func isBadInput(err error) bool { return errors.Is(err, gosolid.ErrBadInput) }
func isUnknown(err error) bool  { return errors.Is(err, gosolid.ErrUnknownMiddleware) }

func TestAllowClientMeta(t *testing.T) {
	rt := route("machine", "/machines/{id}", "id")
	rt.Meta = map[string]json.RawMessage{
		"auth": json.RawMessage(`{"session":"optional"}`),
		"peek": json.RawMessage(`{"surface":"peek"}`),
	}
	typo := route("typo", "/typo")
	typo.Meta = map[string]json.RawMessage{"athu": json.RawMessage(`{"session":"required"}`)}
	forbid := route("forbid", "/forbid")
	forbid.Meta = map[string]json.RawMessage{"auth": json.RawMessage(`{"session":"forbidden"}`)}
	mx := mustMatcher(t, manifest(rt, typo, forbid))
	match := func(path string) gosolid.RouteMatch {
		m, ok, err := mx.Match(path)
		if err != nil || !ok {
			t.Fatalf("Match(%q) = %v %v", path, ok, err)
		}
		return m
	}
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/machines/m1", http.NoBody)
	r.Header.Set("X-User", "ann")

	app := mustNew(t)
	app.Use("auth", authMW)
	if _, err := app.RunMiddlewareChain(t.Context(), r, match("/machines/m1")); !isUnknown(err) {
		t.Errorf("peek before AllowClientMeta: %v", err)
	}

	app.AllowClientMeta("peek")
	res, err := app.RunMiddlewareChain(t.Context(), r, match("/machines/m1"))
	if err != nil {
		t.Fatal(err)
	}
	if got := mustString(res.Context); got != `{"auth":{"viewer":"ann"}}` {
		t.Errorf("Context = %s", got)
	}
	if _, err := app.RunMiddlewareChain(t.Context(), r, match("/typo")); !isUnknown(err) {
		t.Errorf("typo key: %v", err)
	}

	// A registered middleware runs even when its key is also allowed.
	app.AllowClientMeta("auth")
	r.Header.Del("X-User")
	var se *gosolid.StatusError
	if _, err := app.RunMiddlewareChain(t.Context(), r, match("/forbid")); !errors.As(err, &se) {
		t.Errorf("allowed registered key skipped: %v", err)
	}

	defer func() {
		if recover() == nil {
			t.Error("AllowClientMeta accepted an invalid key")
		}
	}()
	app.AllowClientMeta("bad key")
}

// chainRuntime counts renders and loads the data key "m" of the first view
// once per render. The routes it renders must declare it.
type chainRuntime struct {
	renders int
	got     gosolid.RenderRequest
}

func (c *chainRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	c.renders++
	c.got = req
	if _, err := data(ctx, 0, "m"); err != nil {
		return err
	}
	_, err := io.WriteString(out, "<p>ok</p>")
	return err
}

func (*chainRuntime) Close() error { return nil }

const chainRoutes = `{"version":1,"routes":[
  {"id":"machine","path":"/machines/{id}","params":["id"],"module":"m","layouts":[],
   "meta":{"auth":{"session":"required"},"peek":{"surface":"peek"}},
   "data":{"m":{"capability":"machine.get","input":{"id":{"$param":"id"}}}}},
  {"id":"admin","path":"/admin","params":[],"module":"a","layouts":[],"meta":{"auth":{"session":"forbidden"}},"data":{}},
  {"id":"external","path":"/sso","params":[],"module":"s","layouts":[],"meta":{"guard":{"mode":"external"}},"data":{}},
  {"id":"broken","path":"/broken","params":[],"module":"b","layouts":[],"meta":{"auth":{"session":"secret-rule-text","x":1}},"data":{}},
  {"id":"typo","path":"/typo","params":[],"module":"t","layouts":[],"meta":{"athu":{}},"data":{}},
  {"id":"fail","path":"/fail","params":[],"module":"f","layouts":[],"meta":{"guard":{"mode":"fail"}},"data":{}},
  {"id":"open","path":"/open","params":[],"module":"o","layouts":[],"meta":{},"data":{"m":{"capability":"machine.get"}}},
  {"id":"not-found","path":"/404","params":[],"module":"nf","layouts":[],"meta":{"auth":{"session":"required"}},"data":{}}
]}`

func TestColdLoadMiddleware(t *testing.T) {
	var logs bytes.Buffer
	rt := &chainRuntime{}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(chainRoutes)}}), gosolid.WithRuntime(rt), gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}))
	app.Use("auth", authMW)
	app.Use("guard", guardMW)
	app.AllowClientMeta("peek")
	loaderCalls := 0
	var loaderViewer string
	app.Handle("machine.get", gosolid.NewLoader(func(ctx context.Context, in machineInput) (machine, error) {
		loaderCalls++
		v, _ := authMW.FromContext(ctx)
		loaderViewer = v.Viewer
		return machine{ID: in.ID}, nil
	}))

	get := func(target, user string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, target, http.NoBody)
		if user != "" {
			r.Header.Set("X-User", user)
		}
		app.ServeHTTP(rec, r)
		return rec
	}

	denied := []struct {
		target   string
		code     int
		location string
	}{
		{"/machines/m1", http.StatusFound, "/login?next=/machines/m1"},
		{"/sso", http.StatusFound, "https://id.example.com/authorize"},
		{"/admin", http.StatusForbidden, ""},
		{"/broken", http.StatusInternalServerError, ""},
		{"/typo", http.StatusInternalServerError, ""},
		{"/fail", http.StatusInternalServerError, ""},
		{"/nowhere", http.StatusFound, "/login?next=/nowhere"}, // not-found route's meta
	}
	for _, tc := range denied {
		rec := get(tc.target, "")
		if rec.Code != tc.code {
			t.Errorf("%s: status %d, want %d", tc.target, rec.Code, tc.code)
		}
		if got := rec.Header().Get("Location"); got != tc.location {
			t.Errorf("%s: Location %q, want %q", tc.target, got, tc.location)
		}
		for _, leak := range []string{"secret-rule-text", "database down", "athu", "unknown"} {
			if strings.Contains(rec.Body.String(), leak) {
				t.Errorf("%s: body leaks %q: %q", tc.target, leak, rec.Body.String())
			}
		}
	}
	if rt.renders != 0 || loaderCalls != 0 {
		t.Fatalf("denied requests reached the runtime: renders=%d loaders=%d", rt.renders, loaderCalls)
	}
	for _, want := range []string{"database down", `\"athu\"`, "broken"} {
		if !strings.Contains(logs.String(), want) {
			t.Errorf("log lacks %q:\n%s", want, logs.String())
		}
	}

	rec := get("/machines/m1", "ann")
	if rec.Code != http.StatusOK || rec.Body.String() != "<p>ok</p>" {
		t.Fatalf("allowed = %d %q", rec.Code, rec.Body.String())
	}
	if rt.renders != 1 || loaderViewer != "ann" {
		t.Errorf("renders=%d loader viewer=%q", rt.renders, loaderViewer)
	}
	if got := mustString(rt.got.Contexts); got != `[{"auth":{"viewer":"ann"}}]` {
		t.Errorf("Contexts = %s", got)
	}

	if rec := get("/open", ""); rec.Code != http.StatusOK || mustString(rt.got.Contexts) != `[{}]` {
		t.Errorf("open = %d %s", rec.Code, mustString(rt.got.Contexts))
	}
}

func TestColdLoadMiddlewarePerView(t *testing.T) {
	rt := &chainRuntime{}
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(chainRoutes)}}), gosolid.WithRuntime(rt))
	app.Use("auth", authMW)
	app.Use("guard", guardMW)
	app.AllowClientMeta("peek")
	app.Handle("machine.get", gosolid.NewLoader(func(_ context.Context, in machineInput) (machine, error) {
		return machine{ID: in.ID}, nil
	}))
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		out := []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}}
		if p := r.URL.Query().Get("p"); p != "" {
			out = append(out, gosolid.ViewRequest{Name: "peek", Path: p})
		}
		return out
	})

	// An open page with a peek the viewer may not see: the whole request
	// is denied.
	if rec := serve(t, app, http.MethodGet, "/open?p=/admin"); rec.Code != http.StatusForbidden || rt.renders != 0 {
		t.Errorf("forbidden peek = %d, renders %d", rec.Code, rt.renders)
	}

	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/open?p=/machines/m2", http.NoBody)
	r.Header.Set("X-User", "bo")
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("allowed peek = %d", rec.Code)
	}
	if got := mustString(rt.got.Contexts); got != `[{},{"auth":{"viewer":"bo"}}]` {
		t.Errorf("Contexts = %s", got)
	}
}

// viewsRuntime loads key "m" of every view and writes what each returned.
type viewsRuntime struct{}

func (viewsRuntime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	for i := range req.Views {
		v, err := data(ctx, i, "m")
		if err != nil {
			return err
		}
		if _, err := fmt.Fprintf(out, "%d=%s;", i, mustString(v)); err != nil {
			return err
		}
	}
	return nil
}

func (viewsRuntime) Close() error { return nil }

// Each view's loaders see only that view's middleware values, as a /_data
// request for the view alone would: the open page's loader doesn't see
// the viewer the peek's auth middleware found.
func TestLoadersRunUnderTheirViewContext(t *testing.T) {
	app := mustNew(t, gosolid.WithDist(fstest.MapFS{"routes.json": {Data: []byte(chainRoutes)}}), gosolid.WithRuntime(viewsRuntime{}))
	app.Use("auth", authMW)
	app.AllowClientMeta("peek")
	app.Handle("machine.get", gosolid.NewLoader(func(ctx context.Context, in machineInput) (string, error) {
		a, ok := authMW.FromContext(ctx)
		if !ok {
			return in.ID + " anonymous", nil
		}
		return in.ID + " " + a.Viewer, nil
	}))
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		return []gosolid.ViewRequest{{Name: "page", Path: r.URL.EscapedPath()}, {Name: "peek", Path: r.URL.Query().Get("p")}}
	})
	r := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/open?p=/machines/m2", http.NoBody)
	r.Header.Set("X-User", "bo")
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, r)
	if want := `0=" anonymous";1="m2 bo";`; rec.Code != http.StatusOK || rec.Body.String() != want {
		t.Errorf("got %d %q, want %q", rec.Code, rec.Body.String(), want)
	}
}
