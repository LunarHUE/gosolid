//go:build cgo

package quickjs_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// testBundle stands in for dist/ssr.js. __render picks a scenario by URL.
const testBundle = `
const routes = {
  "/": async () => {
    __hostWrite("<html><body><h1>shell</h1>");
    const slow = __goFetch(0, "slow");
    const fast = await __goFetch(0, "fast");
    __hostWrite("<p>fast:" + fast.n + "</p>");
    const s = await slow;
    __hostWrite("<p>slow:" + s.n + "</p></body></html>");
  },
  "/parallel": async () => {
    const order = [];
    const vals = await Promise.all(["a", "b", "c"].map((k) =>
      __goFetch(0, k).then((v) => { order.push(v.k); return v.k; })));
    __hostWrite("order=" + order.join(",") + " all=" + vals.join(","));
  },
  "/timers": () => new Promise((resolve) => {
    const log = [];
    setTimeout(() => log.push("t20"), 20);
    setTimeout((a, b) => log.push("t0:" + a + b), 0, "x", "y");
    setImmediate(() => log.push("imm"));
    clearTimeout(setTimeout(() => log.push("cleared"), 5));
    const imm = setImmediate(() => log.push("cleared-imm"));
    clearImmediate(imm);
    Promise.resolve().then(() => log.push("micro"));
    setTimeout(() => { __hostWrite(log.join(",")); resolve(); }, 40);
  }),
  "/xss": async () => {
    const d = await __goFetch(0, "evil");
    __hostWrite("<script>self.$R=" + __safeJSON(d) + "</script>");
    __hostWrite("<p>roundtrip:" + (d.html === "</script><img src=x onerror=alert(1)>" && d.ls === "a\u2028b\u2029c") + "</p>");
  },
  "/gate": async () => {
    const r = await __goFetch(0, "secret").then(() => "resolved", (e) => e instanceof Error && e.code);
    const ok = await __goFetch(0, "fast");
    __hostWrite("secret=" + r + " fast=" + ok.n);
  },
  "/fetch-args": async () => {
    const out = [];
    for (const view of [-1, 0.5, "0", null]) {
      try { await __goFetch(view, "k"); out.push(view + ":resolved"); }
      catch (e) { out.push(view + ":" + e.name); }
    }
    const v = await __goFetch(1, "k", { input: "evil" }, "more");
    out.push("1:" + v.n);
    __hostWrite(out.join(" "));
  },
  "/loader-error": async () => {
    const r = await __goFetch(0, "fail").then(() => "resolved", (e) => e.message + "/" + e.code);
    __hostWrite("fail=" + r);
  },
  "/count": () => {
    globalThis.n = (globalThis.n || 0) + 1;
    __hostWrite("n=" + globalThis.n);
  },
  "/request": (req) => { __hostWrite(JSON.stringify(req)); },
  "/console": () => { console.warn("careful", { a: 1 }); __hostWrite("ok"); },
  "/throw": () => { throw new Error("sync boom"); },
  "/throw-async": async () => { throw new Error("later boom"); },
  "/throw-type": async () => { null.x; },
  "/read-window": async () => { window.innerWidth; },
  "/read-process": async () => { process.pid; },
  "/read-fetch": async () => { fetch("/"); },
  "/read-unknown": async () => { notAGlobal; },
  "/no-stack": async () => { const e = new ReferenceError("window is not defined"); e.stack = ""; throw e; },
  "/done-error": () => { __hostDone("async boom"); },
  "/stall": () => new Promise(() => {}),
  "/hang": async () => { __hostWrite("<p>before</p>"); await __goFetch(0, "block"); },
  "/spin": () => { for (;;) {} },
  "/two-chunks": async () => { __hostWrite("<p>a</p>"); await null; __hostWrite("<p>b</p>"); },
};
globalThis.__render = (req) => {
  const route = routes[req.url];
  if (!route) throw new Error("no route " + req.url);
  Promise.resolve(route(req)).then(() => __hostDone(), (e) => __hostDone(e));
};
`

func req(url string) gosolid.RenderRequest {
	return gosolid.RenderRequest{URL: url, Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: url}}}
}

var page = req("/count")

func noLoader(context.Context, int, string) (any, error) { return nil, nil }

func quietLogger() *slog.Logger { return slog.New(slog.DiscardHandler) }

func newRuntime(t *testing.T, cfg quickjs.Config) *quickjs.Runtime {
	t.Helper()
	if cfg.Bundle == nil && cfg.Bytecode == nil {
		cfg.Bundle = []byte(testBundle)
	}
	if cfg.Logger == nil {
		cfg.Logger = quietLogger()
	}
	rt, err := quickjs.New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = rt.Close() })
	return rt
}

func render(t *testing.T, rt *quickjs.Runtime, url string, loader gosolid.DataFunc) string {
	t.Helper()
	var b strings.Builder
	if err := rt.Render(context.Background(), req(url), loader, &b); err != nil {
		t.Fatalf("Render %s: %v", url, err)
	}
	return b.String()
}

func TestRenderErrorDiagnosis(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{PoolSize: 1})
	for _, tt := range []struct{ url, message, code string }{
		{"/read-window", "ReferenceError: window is not defined", "GS820"},
		{"/read-process", "ReferenceError: process is not defined", "GS821"},
		{"/read-fetch", "ReferenceError: fetch is not defined", "GS822"},
		{"/no-stack", "ReferenceError: window is not defined", "GS820"},
		{"/read-unknown", "ReferenceError: notAGlobal is not defined", ""},
		{"/throw-async", "later boom", ""},
		{"/throw-type", "cannot read property 'x' of null", ""},
		{"/done-error", "async boom", ""},
	} {
		err := rt.Render(context.Background(), req(tt.url), noLoader, io.Discard)
		if err == nil {
			t.Errorf("%s: no error", tt.url)
			continue
		}
		if first, _, _ := strings.Cut(err.Error(), "\n"); first != "quickjs: render failed: "+tt.message {
			t.Errorf("%s: message = %q, want %q", tt.url, first, tt.message)
		}
		if d, _ := gosolid.DiagnoseRenderError(err); d.Code != tt.code {
			t.Errorf("%s: code = %q, want %q", tt.url, d.Code, tt.code)
		}
	}
}

func TestNew(t *testing.T) {
	if _, err := quickjs.New(quickjs.Config{}); err == nil {
		t.Error("empty bundle: want error")
	}
	if _, err := quickjs.New(quickjs.Config{Bundle: []byte("let =")}); err == nil {
		t.Error("syntax error: want error")
	}
	if _, err := quickjs.New(quickjs.Config{Bundle: []byte("globalThis.x = 1")}); err == nil || !strings.Contains(err.Error(), "__render") {
		t.Errorf("bundle without __render: err = %v", err)
	}
	if _, err := quickjs.New(quickjs.Config{Bundle: []byte("throw new Error('at load')")}); err == nil || !strings.Contains(err.Error(), "at load") {
		t.Errorf("bundle that throws: err = %v", err)
	}
	// gosolid's dev hint matches this text, so it must not drift.
	if _, err := quickjs.New(quickjs.Config{Bundle: []byte("window.location.href")}); err == nil || !strings.Contains(err.Error(), "ReferenceError: window is not defined") {
		t.Errorf("bundle that reads window: err = %v", err)
	}
	rt := newRuntime(t, quickjs.Config{PoolSize: 3})
	if rt.PoolSize() != 3 {
		t.Errorf("PoolSize = %d", rt.PoolSize())
	}
	rt = newRuntime(t, quickjs.Config{})
	if rt.PoolSize() < 1 {
		t.Errorf("PoolSize = %d, want the GOMAXPROCS default", rt.PoolSize())
	}
	if quickjs.EngineVersion == "" {
		t.Error("EngineVersion is empty")
	}
}

func TestBytecode(t *testing.T) {
	code, err := quickjs.Compile([]byte(testBundle))
	if err != nil {
		t.Fatal(err)
	}
	rt := newRuntime(t, quickjs.Config{Bytecode: code, Bundle: []byte("ignored when Bytecode is set")})
	if got := render(t, rt, "/count", noLoader); got != "n=1" {
		t.Errorf("got %q", got)
	}
	if _, err := quickjs.Compile([]byte("let =")); err == nil {
		t.Error("Compile of a syntax error: want error")
	}
}

func TestRenderValidation(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	ctx := context.Background()
	if err := rt.Render(ctx, gosolid.RenderRequest{URL: "/"}, noLoader, io.Discard); err == nil {
		t.Error("no views: want error")
	}
	if err := rt.Render(ctx, page, nil, io.Discard); err == nil {
		t.Error("nil loader: want error")
	}
	if err := rt.Render(ctx, page, noLoader, nil); err == nil {
		t.Error("nil writer: want error")
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if err := rt.Render(canceled, page, noLoader, io.Discard); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled ctx: err = %v", err)
	}
}

func TestRenderRequest(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	r := req("/request")
	r.BuildID = "b7"
	r.Nonce = "testNonce"
	r.Views = append(r.Views, gosolid.ViewRequest{Name: "peek", Path: "/m/1"})
	var b strings.Builder
	if err := rt.Render(context.Background(), r, noLoader, &b); err != nil {
		t.Fatal(err)
	}
	want := `{"url":"/request","buildId":"b7","nonce":"testNonce","views":[{"name":"page","path":"/request"},{"name":"peek","path":"/m/1"}]}`
	if b.String() != want {
		t.Errorf("__render got %s\nwant %s", b.String(), want)
	}
}

func TestRenderRequestContexts(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{})
	r := req("/request")
	r.Contexts = []map[string]any{{"auth": map[string]any{"viewer": "ada"}}}
	r.TrailingSlash = gosolid.TrailingSlashAlways
	var b strings.Builder
	if err := rt.Render(context.Background(), r, noLoader, &b); err != nil {
		t.Fatal(err)
	}
	want := `{"url":"/request","buildId":"","views":[{"name":"page","path":"/request"}],"contexts":[{"auth":{"viewer":"ada"}}],"trailingSlash":"always"}`
	if b.String() != want {
		t.Errorf("__render got %s\nwant %s", b.String(), want)
	}
}

func TestConsole(t *testing.T) {
	var buf bytes.Buffer
	rt := newRuntime(t, quickjs.Config{Logger: slog.New(slog.NewTextHandler(&buf, nil))})
	render(t, rt, "/console", noLoader)
	if got := buf.String(); !strings.Contains(got, "level=WARN") || !strings.Contains(got, `message="careful {\"a\":1}"`) {
		t.Errorf("log = %q", got)
	}
}

func TestClose(t *testing.T) {
	rt, err := quickjs.New(quickjs.Config{Bundle: []byte(testBundle), PoolSize: 2})
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			_ = rt.Render(context.Background(), page, noLoader, io.Discard)
			_ = rt.Close()
		})
	}
	wg.Wait()
	if err := rt.Close(); err != nil {
		t.Errorf("second Close = %v", err)
	}
	if err := rt.Render(context.Background(), page, noLoader, io.Discard); !errors.Is(err, quickjs.ErrClosed) {
		t.Errorf("Render after Close = %v", err)
	}
}

// Many renders at once share the pool without mixing state.
func TestConcurrentRenders(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{PoolSize: 3})
	loader := func(_ context.Context, _ int, key string) (any, error) {
		time.Sleep(time.Millisecond)
		return map[string]string{"k": key}, nil
	}
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			var b strings.Builder
			if err := rt.Render(context.Background(), req("/parallel"), loader, &b); err != nil {
				t.Error(err)
				return
			}
			if !strings.HasSuffix(b.String(), "all=a,b,c") {
				t.Errorf("got %q", b.String())
			}
		})
	}
	wg.Wait()
}
