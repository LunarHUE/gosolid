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
      out.data = await __goFetch("data", { url: req.url, ctx });
      break;
    case 1:
      // Fire and forget: the fetch settles, if ever, after this render.
      __goFetch("data", { url: req.url }).catch(() => {});
      break;
    case 2:
      out.data = await __goFetch("data", null).then(
        (d) => JSON.parse(JSON.stringify(d)),
        (e) => ({ failed: e.code }));
      break;
    case 3: {
      const d = await __goFetch("data", ctx);
      const s = __safeJSON(d) ?? "";
      for (let i = 0; i < 64; i++) __hostWrite(s);
      break;
    }
    case 4:
      out.data = await __goFetch("forbidden", {}).then(() => "resolved", (e) => e.code);
      break;
    case 5:
      setTimeout(() => {}, 1);
      out.data = String(await __goFetch("data", req.url).catch((e) => e.code));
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
		Bundle:              []byte(fuzzBundle),
		PoolSize:            2,
		Logger:              quietLogger(),
		Limits:              limits,
		AllowedCapabilities: []string{"data"},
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
		loader := func(context.Context, string, json.RawMessage) (any, error) {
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
