package gosolid_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"strings"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// echoed is what the echo upstream saw.
type echoed struct {
	Method, Path, RawPath, Query, Body, Host string
	Header                                   http.Header
}

// newEcho starts an upstream that answers with what it got, and counts
// its requests.
func newEcho(t *testing.T) (*httptest.Server, *atomic.Int32) {
	t.Helper()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Upstream", "1")
		_ = json.NewEncoder(w).Encode(echoed{
			Method: r.Method, Path: r.URL.Path, RawPath: r.URL.EscapedPath(), Query: r.URL.RawQuery,
			Body: string(body), Host: r.Host, Header: r.Header,
		})
	}))
	t.Cleanup(srv.Close)
	return srv, &hits
}

func doProxy(t *testing.T, h http.Handler, method, target, body string, header http.Header) (*httptest.ResponseRecorder, echoed) {
	t.Helper()
	var rd io.Reader = http.NoBody
	if body != "" {
		rd = strings.NewReader(body)
	}
	req := httptest.NewRequestWithContext(t.Context(), method, target, rd)
	for k, v := range header {
		req.Header[k] = v
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var got echoed
	if rec.Header().Get("X-Upstream") == "1" {
		if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
			t.Fatalf("%s %s: %v", method, target, err)
		}
	}
	return rec, got
}

func TestProxyForwards(t *testing.T) {
	up, hits := newEcho(t)
	app := mustNew(t, gosolid.WithProxy("/api", up.URL))

	rec, got := doProxy(t, app, http.MethodGet, "/api/users?x=1&y=a%20b", "", http.Header{"X-Custom": {"v"}, "Cookie": {"s=1"}})
	if rec.Code != http.StatusOK || got.Method != http.MethodGet || got.Path != "/api/users" || got.Query != "x=1&y=a%20b" {
		t.Fatalf("GET = %d %+v", rec.Code, got)
	}
	if got.Header.Get("X-Custom") != "v" || got.Header.Get("Cookie") != "s=1" {
		t.Errorf("headers = %v", got.Header)
	}
	if got.Host != strings.TrimPrefix(up.URL, "http://") {
		t.Errorf("Host = %q, want the target's", got.Host)
	}

	rec, got = doProxy(t, app, http.MethodPost, "/api/orders", `{"n":1}`, http.Header{"Content-Type": {"application/json"}})
	if rec.Code != http.StatusOK || got.Method != http.MethodPost || got.Body != `{"n":1}` || got.Header.Get("Content-Type") != "application/json" {
		t.Errorf("POST = %d %+v", rec.Code, got)
	}

	// The prefix itself and its escaped segments go through as they are.
	if _, got = doProxy(t, app, http.MethodGet, "/api", "", nil); got.Path != "/api" {
		t.Errorf("/api went to %q", got.Path)
	}
	if _, got = doProxy(t, app, http.MethodGet, "/api/a%2Fb", "", nil); got.RawPath != "/api/a%2Fb" {
		t.Errorf("/api/a%%2Fb went to %q", got.RawPath)
	}

	// Segment boundary: /apiv2 and /ap are not under /api.
	before := hits.Load()
	for _, target := range []string{"/apiv2", "/apiv2/x", "/ap", "/"} {
		if rec := serve(t, app, http.MethodGet, target); rec.Header().Get("X-Upstream") != "" {
			t.Errorf("%s was proxied", target)
		}
	}
	if hits.Load() != before {
		t.Errorf("upstream got %d requests for paths outside /api", hits.Load()-before)
	}
}

func TestProxyXForwarded(t *testing.T) {
	up, _ := newEcho(t)
	app := mustNew(t, gosolid.WithProxy("/api/", up.URL))
	_, got := doProxy(t, app, http.MethodGet, "http://app.example.com/api/x", "", http.Header{
		"X-Forwarded-For":   {"6.6.6.6"},
		"X-Forwarded-Host":  {"evil.com"},
		"X-Forwarded-Proto": {"https"},
	})
	if xff := got.Header.Get("X-Forwarded-For"); xff != "192.0.2.1" {
		t.Errorf("X-Forwarded-For = %q, want only the client address", xff)
	}
	if h := got.Header.Get("X-Forwarded-Host"); h != "app.example.com" {
		t.Errorf("X-Forwarded-Host = %q", h)
	}
	if p := got.Header.Get("X-Forwarded-Proto"); p != "http" {
		t.Errorf("X-Forwarded-Proto = %q", p)
	}
}

func TestProxyStripPrefix(t *testing.T) {
	up, _ := newEcho(t)
	for _, tt := range []struct {
		prefix, target string
		strip          bool
		req, want      string
	}{
		{"/api", "", true, "/api/users", "/users"},
		{"/api", "", true, "/api", "/"},
		{"/api", "", true, "/api/", "/"},
		{"/api", "", false, "/api/users", "/api/users"},
		{"/api", "/v2", true, "/api/users", "/v2/users"},
		{"/api", "/v2/", true, "/api/users", "/v2/users"},
		{"/api", "/v2", false, "/api/users", "/v2/api/users"},
		{"/api/", "/v2", true, "/api/a%2Fb", "/v2/a%2Fb"},
		{"/api", "/v2", true, "/api", "/v2"},
		{"/api/", "/v2", true, "/api", "/v2"},
		{"/api", "/v2", true, "/api/", "/v2/"},
		{"/api", "/v2/", true, "/api", "/v2/"},
		{"/api", "/v2/", true, "/api/", "/v2/"},
		{"/api", "/", true, "/api", "/"},
		{"/api", "/v2%2Fx", true, "/api", "/v2%2Fx"},
		{"/api", "/v2%2Fx", true, "/api/a%2Fb", "/v2%2Fx/a%2Fb"},
		{"/api", "/v2", false, "/api", "/v2/api"},
		{"/", "/v2", true, "/users", "/v2/users"},
	} {
		app := mustNew(t, gosolid.WithProxy(tt.prefix, up.URL+tt.target, gosolid.ProxyConfig{StripPrefix: tt.strip}))
		_, got := doProxy(t, app, http.MethodGet, tt.req+"?q=1", "", nil)
		if got.RawPath != tt.want || got.Query != "q=1" {
			t.Errorf("prefix %q target %q strip %v: %s went to %q?%s, want %q?q=1", tt.prefix, tt.target, tt.strip, tt.req, got.RawPath, got.Query, tt.want)
		}
	}
	// No query on the request leaves none on the upstream's.
	bare := mustNew(t, gosolid.WithProxy("/api", up.URL+"/v2", gosolid.ProxyConfig{StripPrefix: true}))
	if _, got := doProxy(t, bare, http.MethodGet, "/api", "", nil); got.RawPath != "/v2" || got.Query != "" {
		t.Errorf("exact prefix: %q?%s, want /v2", got.RawPath, got.Query)
	}
	// The target's own query is kept alongside the request's.
	app := mustNew(t, gosolid.WithProxy("/api", up.URL+"/v2?key=k", gosolid.ProxyConfig{StripPrefix: true}))
	if _, got := doProxy(t, app, http.MethodGet, "/api/x?q=1", "", nil); got.Path != "/v2/x" || got.Query != "key=k&q=1" {
		t.Errorf("target query: %q?%s", got.Path, got.Query)
	}
	if _, got := doProxy(t, app, http.MethodGet, "/api?q=1", "", nil); got.Path != "/v2" || got.Query != "key=k&q=1" {
		t.Errorf("target query, exact prefix: %q?%s", got.Path, got.Query)
	}
}

func TestProxyModifyRequest(t *testing.T) {
	up, _ := newEcho(t)
	app := mustNew(t, gosolid.WithProxy("/api", up.URL, gosolid.ProxyConfig{
		ModifyRequest: func(pr *httputil.ProxyRequest) {
			pr.Out.Header.Set("Authorization", "Bearer svc")
			pr.Out.Header.Del("Cookie")
			pr.Out.Host = pr.In.Host
		},
	}))
	_, got := doProxy(t, app, http.MethodGet, "http://app.example.com/api/x", "", http.Header{"Cookie": {"s=1"}})
	if got.Header.Get("Authorization") != "Bearer svc" || got.Header.Get("Cookie") != "" || got.Host != "app.example.com" {
		t.Errorf("modified request = %+v", got)
	}
}

func TestProxyErrors(t *testing.T) {
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()

	app := mustNew(t, gosolid.WithProxy("/api", deadURL))
	if rec := serve(t, app, http.MethodGet, "/api/x"); rec.Code != http.StatusBadGateway {
		t.Errorf("default error handler = %d", rec.Code)
	}

	var gotErr error
	app = mustNew(t, gosolid.WithProxy("/api", deadURL, gosolid.ProxyConfig{
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			gotErr = err
			http.Error(w, "upstream down", http.StatusServiceUnavailable)
		},
	}))
	rec := serve(t, app, http.MethodGet, "/api/x")
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "upstream down") || gotErr == nil {
		t.Errorf("custom error handler = %d %q, err %v", rec.Code, rec.Body.String(), gotErr)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestProxyTransport(t *testing.T) {
	var seen string
	app := mustNew(t, gosolid.WithProxy("/api", "https://upstream.internal", gosolid.ProxyConfig{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			seen = r.URL.String()
			return &http.Response{StatusCode: http.StatusTeapot, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("tea")), Request: r}, nil
		}),
	}))
	rec := serve(t, app, http.MethodGet, "/api/pot?x=1")
	if rec.Code != http.StatusTeapot || rec.Body.String() != "tea" || seen != "https://upstream.internal/api/pot?x=1" {
		t.Errorf("transport: %d %q, saw %q", rec.Code, rec.Body.String(), seen)
	}
}

func TestProxyStreaming(t *testing.T) {
	release := make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = io.WriteString(w, "data: 1\n\n")
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Error(err)
			return
		}
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		_, _ = io.WriteString(w, "data: 2\n\n")
	}))
	defer up.Close()
	defer close(release)

	app := mustNew(t, gosolid.WithProxy("/events", up.URL, gosolid.ProxyConfig{FlushInterval: -1}))
	srv := httptest.NewServer(app)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/events", http.NoBody)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = resp.Body.Close() }()
	// The first event arrives while the upstream is still holding the
	// response open.
	line, err := bufio.NewReader(resp.Body).ReadString('\n')
	if err != nil || line != "data: 1\n" {
		t.Fatalf("first line = %q, %v", line, err)
	}
}

func TestProxyCancel(t *testing.T) {
	started, canceled := make(chan struct{}), make(chan struct{})
	up := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
		close(canceled)
	}))
	defer up.Close()
	app := mustNew(t, gosolid.WithProxy("/slow", up.URL))
	srv := httptest.NewServer(app)
	defer srv.Close()

	ctx, cancel := context.WithCancel(t.Context())
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/slow", http.NoBody)
	errc := make(chan error, 1)
	go func() {
		resp, err := srv.Client().Do(req)
		if err == nil {
			_ = resp.Body.Close()
		}
		errc <- err
	}()
	<-started
	cancel()
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("upstream request was not canceled")
	}
	if err := <-errc; !errors.Is(err, context.Canceled) {
		t.Errorf("client err = %v", err)
	}
}

func TestProxyObserverError(t *testing.T) {
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	bad := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer bad.Close()

	var rec recorder
	var logs bytes.Buffer
	app := mustNew(t,
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}),
		gosolid.WithRequestObserver(rec.observe),
		gosolid.WithProxy("/down", deadURL),
		gosolid.WithProxy("/bad", bad.URL),
	)
	res := serve(t, app, http.MethodGet, "/down")
	if res.Code != http.StatusBadGateway || res.Body.String() != "Bad Gateway\n" {
		t.Errorf("/down = %d %q", res.Code, res.Body.String())
	}
	ev := rec.only(t)
	var opErr *net.OpError
	if ev.Kind != gosolid.KindHTTP || ev.Status != http.StatusBadGateway || ev.Aborted || !errors.As(ev.Err, &opErr) || opErr.Op != "dial" {
		t.Errorf("/down event = %+v, want http 502 with the dial error", ev)
	}
	logged := false
	for line := range strings.Lines(logs.String()) {
		if strings.Contains(line, "msg="+gosolid.RequestLogMessage+" ") {
			logged = strings.Contains(line, " err=")
		}
	}
	if !logged {
		t.Errorf("request record has no err:\n%s", logs.String())
	}

	// A 502 the upstream sent isn't the App's error.
	if res := serve(t, app, http.MethodGet, "/bad"); res.Code != http.StatusBadGateway {
		t.Errorf("/bad = %d", res.Code)
	}
	if ev := rec.only(t); ev.Status != http.StatusBadGateway || ev.Err != nil {
		t.Errorf("/bad event = %+v, want 502 and no error", ev)
	}
}

func TestProxyObserverCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	up := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		cancel()
		<-r.Context().Done()
	}))
	defer up.Close()

	var rec recorder
	var logs bytes.Buffer
	app := mustNew(t,
		gosolid.WithLogger(gosolid.LoggerConfig{Handler: slog.NewTextHandler(&logs, nil)}),
		gosolid.WithRequestObserver(rec.observe),
		gosolid.WithProxy("/slow", up.URL),
	)
	res := httptest.NewRecorder()
	app.ServeHTTP(res, httptest.NewRequestWithContext(ctx, http.MethodGet, "/slow", http.NoBody))
	if ev := rec.only(t); res.Code != http.StatusBadGateway || ev.Status != http.StatusBadGateway || !ev.Aborted || ev.Err != nil {
		t.Errorf("canceled: code %d, event %+v, want an aborted 502 with no error", res.Code, ev)
	}
	if strings.Contains(logs.String(), "proxy upstream failed") {
		t.Errorf("cancellation was logged as an upstream failure:\n%s", logs.String())
	}
}

func TestProxyReservedPaths(t *testing.T) {
	up, hits := newEcho(t)
	webFS := fstest.MapFS{"client/client.js": {Data: []byte("js")}}
	app := mustNew(t, gosolid.WithDist(webFS), gosolid.WithProxy("/", up.URL))
	if _, got := doProxy(t, app, http.MethodGet, "/anything/here", "", nil); got.Path != "/anything/here" {
		t.Errorf("/anything/here went to %q", got.Path)
	}
	before := hits.Load()
	if rec := serve(t, app, http.MethodGet, "/_client/client.js"); rec.Body.String() != "js" {
		t.Errorf("/_client/client.js = %d %q", rec.Code, rec.Body.String())
	}
	if rec := serve(t, app, http.MethodGet, "/_data?path=/"); rec.Header().Get("X-Upstream") != "" {
		t.Error("/_data was proxied")
	}
	if hits.Load() != before {
		t.Error("a reserved path reached the upstream")
	}

	// A prefix that names the reserved path takes it.
	app = mustNew(t, gosolid.WithDist(webFS), gosolid.WithProxy("/_client", up.URL))
	if _, got := doProxy(t, app, http.MethodGet, "/_client/client.js", "", nil); got.Path != "/_client/client.js" {
		t.Errorf("/_client/client.js went to %q", got.Path)
	}
}

func TestProxyConfigErrors(t *testing.T) {
	for _, tt := range []struct {
		prefix, target string
		cfgs           []gosolid.ProxyConfig
	}{
		{"api", "http://up", nil},
		{"", "http://up", nil},
		{"//api", "http://up", nil},
		{"/api?x=1", "http://up", nil},
		{"/a/../b", "http://up", nil},
		{"/a//b", "http://up", nil},
		{"/a/{id}", "http://up", nil},
		{"/a%20b", "http://up", nil},
		{"/a\\b", "http://up", nil},
		{"/a\nb", "http://up", nil},
		{"/api", "", nil},
		{"/api", "up:8080", nil},
		{"/api", "ftp://up", nil},
		{"/api", "http://", nil},
		{"/api", "http://user:pw@up", nil},
		{"/api", "http://up/#frag", nil},
		{"/api", "http://up/\n", nil},
		{"/api", "http://up", []gosolid.ProxyConfig{{}, {}}},
	} {
		_, err := gosolid.New(gosolid.WithProxy(tt.prefix, tt.target, tt.cfgs...))
		if err == nil || !strings.Contains(err.Error(), "gosolid[GS825]") {
			t.Errorf("WithProxy(%q, %q, %d configs): err = %v, want GS825", tt.prefix, tt.target, len(tt.cfgs), err)
		}
	}
}

func TestRulePrecedence(t *testing.T) {
	up, hits := newEcho(t)
	rt := &scriptRuntime{}
	// Registered in reverse order: precedence doesn't depend on it.
	app := newRewriteApp(t, rt,
		gosolid.WithRewrite("/api/rewritten", "/b"),
		gosolid.WithRewrite("/page", "/b"),
		gosolid.WithProxy("/api", up.URL),
		gosolid.WithRedirect("/api/old", "/api/new", http.StatusMovedPermanently),
	)
	// Redirect beats proxy.
	if rec := serve(t, app, http.MethodGet, "/api/old"); rec.Code != http.StatusMovedPermanently || rec.Header().Get("Location") != "/api/new" {
		t.Errorf("/api/old = %d %q", rec.Code, rec.Header().Get("Location"))
	}
	// Proxy beats rewrite.
	if _, got := doProxy(t, app, http.MethodGet, "/api/rewritten", "", nil); got.Path != "/api/rewritten" {
		t.Errorf("/api/rewritten went to %q", got.Path)
	}
	// Rewrite beats the page the path would render.
	rt.got = gosolid.RenderRequest{}
	if rec := serve(t, app, http.MethodGet, "/page"); rec.Code != http.StatusOK || rt.got.URL != "/b" {
		t.Errorf("/page = %d, rendered %q", rec.Code, rt.got.URL)
	}
	// Path validation beats them all.
	before := hits.Load()
	for _, target := range []string{"/api/%2e%2e/secret", "/api/a%00", "/api/%5C"} {
		if rec := serve(t, app, http.MethodGet, target); rec.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400", target, rec.Code)
		}
	}
	if hits.Load() != before {
		t.Error("an unsafe path reached the upstream")
	}
}

func TestProxyObserverTransportCancellation(t *testing.T) {
	var rec recorder
	app := mustNew(t,
		gosolid.WithRequestObserver(rec.observe),
		gosolid.WithProxy("/api", "http://upstream.test", gosolid.ProxyConfig{
			Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				return nil, context.Canceled
			}),
		}),
	)
	serve(t, app, http.MethodGet, "/api")
	if ev := rec.only(t); ev.Status != http.StatusBadGateway || ev.Aborted || !errors.Is(ev.Err, context.Canceled) {
		t.Errorf("transport canceled a live request: event %+v, want 502 with the transport error", ev)
	}
}
