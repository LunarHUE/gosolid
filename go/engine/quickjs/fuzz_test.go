//go:build cgo

package quickjs_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// fuzzBundle reads the whole request, fetches data through __goFetch and
// echoes all of it as one JSON document. mode picks how it uses the
// loader's answer, so one bundle covers the paths a real one takes.
const fuzzBundle = `
let renders = 0;
globalThis.__render = (req) => {
  renders++;
  const ctx = req.contexts && req.contexts[0];
  const mode = (ctx && typeof ctx.mode === "number") ? ctx.mode : 0;
  (async () => {
    __hostWrite("<!--start-->");
    const out = { url: req.url, views: req.views, contexts: req.contexts ?? null };
    switch (mode % 6) {
    case 0:
      out.data = await __goFetch(0, "data");
      break;
    case 1:
      // Fire and forget: the fetch settles, if ever, after this render.
      __goFetch(0, "data").catch(() => {});
      break;
    case 2:
      out.data = await __goFetch(0, "data").then(
        (d) => JSON.parse(JSON.stringify(d)),
        (e) => ({ failed: e.code }));
      break;
    case 3: {
      const d = await __goFetch(0, "data");
      const s = __safeJSON(d) ?? "";
      for (let i = 0; i < 64; i++) __hostWrite(s);
      break;
    }
    case 4:
      out.data = await __goFetch(0, "forbidden").then(() => "resolved", (e) => e.code);
      break;
    case 5:
      setTimeout(() => {}, 1);
      out.data = String(await __goFetch(0, "data").catch((e) => e.code));
      break;
    }
    __hostWrite("<!--json-->" + __safeJSON(out));
  })().then(() => __hostDone(), (e) => __hostDone(e));
};
`

// fuzzOutputLimit is small enough that mode 3 crosses it with a large
// loader answer.
const fuzzOutputLimit = 256 << 10

func FuzzQuickJSRender(f *testing.F) {
	deep := strings.Repeat("[", 20000) + strings.Repeat("]", 20000)
	deepObj := strings.Repeat(`{"a":`, 3000) + "1" + strings.Repeat("}", 3000)
	for _, s := range []struct {
		url, ctx, data string
	}{
		{"/", `{"mode":0}`, `{"ok":true}`},
		{"/machines/m1?tab=logs", `{"mode":0,"auth":{"viewer":{"id":"u1"}}}`, `[1,2,3]`},
		{"/a\x00b", `{"mode":0,"s":"\u0000"}`, `"\u0000"`},
		{"/\xff\xfe", `{"mode":2}`, `"\ud800"`},
		{"/x", `{"mode":2,"s":"\udfff\ud800"}`, `{"k":"\udc00x"}`},
		{"/x", `{"mode":0}`, deep},
		{"/x", `{"mode":2}`, deepObj},
		{"/x", `{"mode":0,"nest":` + deepObj + `}`, `1`},
		{"/x", `{"mode":3}`, `"` + strings.Repeat("A", 8<<10) + `"`},
		{"/x", `{"mode":3}`, `"</script><script>alert(1)</script> "`},
		{"/x", `{"mode":1}`, `{}`},
		{"/x", `{"mode":4}`, `{}`},
		{"/x", `{"mode":5}`, `null`},
		{"/x", `{"mode":0}`, `not json`},
		{"/x", `{"mode":0}`, ``},
		{"/x", `not json`, `1`},
		{"/x", `{"mode":1e308}`, `1`},
		{"/x", `{"mode":-1}`, `1`},
		{"/x", `{"__proto__":{"polluted":1},"mode":0}`, `{"__proto__":{"x":1}}`},
		{strings.Repeat("/a", 4000), `{}`, `1`},
	} {
		f.Add(s.url, []byte(s.ctx), []byte(s.data))
	}

	limits := quickjs.Limits{
		RenderTimeout:      2 * time.Second,
		MaxOutputBytes:     fuzzOutputLimit,
		PoolAcquireTimeout: 5 * time.Second,
	}
	// One pool for every input, so state one render leaves behind meets
	// the next.
	rt, err := quickjs.New(quickjs.Config{
		Bundle:   []byte(fuzzBundle),
		PoolSize: 2,
		Logger:   quietLogger(),
		Limits:   limits,
	})
	if err != nil {
		f.Fatal(err)
	}
	f.Cleanup(func() { _ = rt.Close() })

	f.Fuzz(func(t *testing.T, url string, ctxJSON, data []byte) {
		var ctx map[string]any
		if json.Unmarshal(ctxJSON, &ctx) != nil {
			ctx = map[string]any{"raw": string(ctxJSON)}
		}
		req := gosolid.RenderRequest{
			URL:      url,
			BuildID:  "fuzz",
			Views:    []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: url}},
			Contexts: []map[string]any{ctx},
		}
		loader := func(_ context.Context, _ int, key string) (any, error) {
			if key != "data" {
				return nil, gosolid.ErrUndeclaredCapability
			}
			return json.RawMessage(data), nil
		}

		var out bytes.Buffer
		start := time.Now()
		err := rt.Render(t.Context(), req, loader, &out)
		if d := time.Since(start); d > limits.RenderTimeout+time.Second {
			t.Fatalf("Render took %v, past RenderTimeout %v", d, limits.RenderTimeout)
		}
		if out.Len() > fuzzOutputLimit {
			t.Fatalf("Render wrote %d bytes, past MaxOutputBytes %d", out.Len(), fuzzOutputLimit)
		}
		if err != nil {
			if errors.Is(err, quickjs.ErrPoolBusy) || errors.Is(err, quickjs.ErrClosed) {
				t.Fatalf("Render: %v", err)
			}
			return
		}

		// The page this render wrote must be this request's, whatever the
		// renders before it did.
		_, doc, ok := strings.Cut(out.String(), "<!--json-->")
		if !ok || !strings.HasPrefix(out.String(), "<!--start-->") {
			t.Fatalf("Render output %q has no echo", out.String())
		}
		var echo struct {
			URL   string                `json:"url"`
			Views []gosolid.ViewRequest `json:"views"`
		}
		if err := json.Unmarshal([]byte(doc), &echo); err != nil {
			t.Fatalf("echo %q: %v", doc, err)
		}
		if want := roundTrip(t, url); echo.URL != want || len(echo.Views) != 1 || echo.Views[0].Path != want {
			t.Fatalf("echo url %q views %v, want %q", echo.URL, echo.Views, want)
		}
	})
}

// roundTrip returns s as it comes back from JSON: invalid UTF-8 becomes
// U+FFFD.
func roundTrip(t *testing.T, s string) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Fatal(err)
	}
	var out string
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func FuzzURLParse(f *testing.F) {
	for _, tc := range [][2]string{
		{"https://example.com/a/../b?x=1#h", ""},
		{"../rel?k=v", "https://user:pass@example.com:8443/dir/sub/"},
		{"http://[::1]:8080/", ""},
		{"http://0x7f.1/", ""},
		{"https://bücher.example/path", ""},
		{"https://ｅx\u00adample。com/", ""},
		{"file:///C:/Users/test", ""},
		{"mailto:a@b.com?s=1", ""},
		{"not a valid url", ""},
	} {
		f.Add(tc[0], tc[1])
	}

	const bundle = `
globalThis.__render = (req) => {
  const ctx = req.contexts[0];
  const u = URL.parse(ctx.raw, ctx.base || undefined);
  if (u === null) {
    __hostWrite("null");
  } else {
    const u2 = new URL(u.href);
    __hostWrite(JSON.stringify({ href: u.href, idem: u2.href === u.href }));
  }
  __hostDone();
};
`
	rt, err := quickjs.New(quickjs.Config{
		Bundle:   []byte(bundle),
		PoolSize: 2,
		Logger:   quietLogger(),
		Limits:   quickjs.Limits{RenderTimeout: time.Second, PoolAcquireTimeout: 5 * time.Second},
	})
	if err != nil {
		f.Fatal(err)
	}
	f.Cleanup(func() { _ = rt.Close() })

	f.Fuzz(func(t *testing.T, raw, base string) {
		req := gosolid.RenderRequest{
			URL:      "/",
			Views:    []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}},
			Contexts: []map[string]any{{"raw": raw, "base": base}},
		}
		var out bytes.Buffer
		if err := rt.Render(t.Context(), req, func(context.Context, int, string) (any, error) { return nil, nil }, &out); err != nil {
			t.Fatalf("URL.parse(%q, %q) errored: %v", raw, base, err)
		}
		if out.String() == "null" {
			return
		}
		var res struct {
			Href string `json:"href"`
			Idem bool   `json:"idem"`
		}
		if err := json.Unmarshal(out.Bytes(), &res); err != nil {
			t.Fatalf("bad output %q: %v", out.String(), err)
		}
		if !res.Idem {
			t.Fatalf("URL.href not idempotent for (%q, %q): %q", raw, base, res.Href)
		}
	})
}

func FuzzTextCodec(f *testing.F) {
	f.Add("hello world", []byte("hello world"))
	f.Add("🚀 café", []byte{0xef, 0xbb, 0xbf, 0xff, 0xc2, 0x80, 0xf0, 0x9f})
	f.Add("", []byte{})

	const bundle = `
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { ignoreBOM: true });
globalThis.__render = (req) => {
  const ctx = req.contexts[0];
  const encoded = enc.encode(ctx.str);
  const rt = dec.decode(encoded);
  const rawBytes = Uint8Array.from(ctx.bytes);
  const decoded = dec.decode(rawBytes);
  __hostWrite(JSON.stringify({ ok: rt === ctx.str.toWellFormed(), len: decoded.length }));
  __hostDone();
};
`
	rt, err := quickjs.New(quickjs.Config{
		Bundle:   []byte(bundle),
		PoolSize: 2,
		Logger:   quietLogger(),
		Limits:   quickjs.Limits{RenderTimeout: time.Second, PoolAcquireTimeout: 5 * time.Second},
	})
	if err != nil {
		f.Fatal(err)
	}
	f.Cleanup(func() { _ = rt.Close() })

	f.Fuzz(func(t *testing.T, s string, b []byte) {
		if len(s) > 4096 || len(b) > 4096 {
			return
		}
		ints := make([]int, len(b))
		for i, v := range b {
			ints[i] = int(v)
		}
		req := gosolid.RenderRequest{
			URL:      "/",
			Views:    []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}},
			Contexts: []map[string]any{{"str": s, "bytes": ints}},
		}
		var out bytes.Buffer
		if err := rt.Render(t.Context(), req, func(context.Context, int, string) (any, error) { return nil, nil }, &out); err != nil {
			t.Fatalf("TextCodec fuzz error: %v", err)
		}
		var res struct {
			OK bool `json:"ok"`
		}
		if err := json.Unmarshal(out.Bytes(), &res); err != nil || !res.OK {
			t.Fatalf("TextCodec roundtrip failed: %q (%v)", out.String(), err)
		}
	})
}
