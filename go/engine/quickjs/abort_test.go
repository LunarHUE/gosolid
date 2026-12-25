//go:build cgo

package quickjs

import (
	"bytes"
	"context"
	"log/slog"
	"testing"
)

// Expected values follow the DOM standard's "signal abort" and "add an event
// listener". e2e/specs/abort-signal.spec.ts checks the same rules in a browser.
func TestAbortOrder(t *testing.T) {
	tests := []struct {
		name, body, want string
	}{
		{
			"a dependent signal is aborted inside its source's listener",
			`const ac = new AbortController();
			const any = AbortSignal.any([ac.signal]);
			ac.signal.addEventListener("abort", () => log.push(any.aborted, any.reason));
			ac.abort("why");
			log.push(any.aborted);`,
			`[true,"why",true]`,
		},
		{
			"every nested signal is aborted before the first listener",
			`const ac = new AbortController();
			const a = AbortSignal.any([ac.signal]);
			const b = AbortSignal.any([a, new AbortController().signal]);
			const c = AbortSignal.any([b, ac.signal]);
			c.onabort = () => log.push("c");
			b.onabort = () => log.push("b");
			a.onabort = () => log.push("a");
			ac.signal.onabort = () => log.push("source", a.aborted, b.aborted, c.aborted);
			ac.abort();
			log.push(a.reason === ac.signal.reason, c.reason === ac.signal.reason, c.reason.name);`,
			`["source",true,true,true,"a","b","c",true,true,"AbortError"]`,
		},
		{
			"a signal listener is removed before an earlier abort listener runs",
			`const ac = new AbortController();
			const target = new EventTarget();
			ac.signal.addEventListener("abort", () => target.dispatchEvent(new Event("flush")));
			target.addEventListener("flush", () => log.push("flush"), { signal: ac.signal });
			target.addEventListener("flush", () => log.push("kept"));
			ac.abort();`,
			`["kept"]`,
		},
		{
			"a composite's algorithms run after its source's listeners and before its own",
			`const ac = new AbortController();
			const any = AbortSignal.any([ac.signal]);
			const target = new EventTarget();
			any.addEventListener("abort", () => { log.push("any"); target.dispatchEvent(new Event("flush")); });
			ac.signal.addEventListener("abort", () => { log.push("source"); target.dispatchEvent(new Event("flush")); });
			target.addEventListener("flush", () => log.push("flush"), { signal: any });
			ac.abort();`,
			`["source","flush","any"]`,
		},
		{
			"an abort listener can be tied to its own signal",
			`const ac = new AbortController();
			ac.signal.addEventListener("abort", () => log.push("tied"), { signal: ac.signal });
			ac.signal.addEventListener("abort", () => log.push("plain"));
			ac.abort();`,
			`["plain"]`,
		},
		{
			"aborting removes only the listener it was given with",
			`const ac = new AbortController();
			const target = new EventTarget();
			const fn = () => log.push("flush");
			target.addEventListener("flush", fn, { signal: ac.signal });
			target.removeEventListener("flush", fn);
			target.addEventListener("flush", fn);
			ac.abort();
			target.dispatchEvent(new Event("flush"));`,
			`["flush"]`,
		},
		{
			"a second source or a second abort changes nothing",
			`const one = new AbortController(), two = new AbortController();
			const any = AbortSignal.any([one.signal, two.signal, one.signal]);
			any.addEventListener("abort", () => { log.push(any.reason); two.abort("nested"); });
			one.abort("first");
			two.abort("second");
			one.abort("third");
			log.push(any.reason, two.signal.reason);`,
			`["first","first","nested"]`,
		},
		{
			"a throwing listener doesn't stop the signals after it",
			`const ac = new AbortController();
			const any = AbortSignal.any([ac.signal]);
			ac.signal.addEventListener("abort", () => { throw new Error("listener"); });
			any.addEventListener("abort", () => log.push("any"));
			ac.abort();`,
			`["any"]`,
		},
		{
			"signals made from an aborted or empty list",
			`const done = AbortSignal.any([new AbortController().signal, AbortSignal.abort("done")]);
			const none = AbortSignal.any([]);
			none.addEventListener("abort", () => log.push("never"));
			log.push(done.aborted, done.reason, none.aborted, AbortSignal.any([none]).aborted);
			for (const bad of [null, 1, {}, new EventTarget()]) {
				try { AbortSignal.any([bad]); } catch (e) { log.push(e.name); }
			}`,
			`[true,"done",false,false,"TypeError","TypeError","TypeError","TypeError"]`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := runWebScript(t, "const log = [];"+tt.body+"return log;"); got != tt.want {
				t.Errorf("got %s, want %s", got, tt.want)
			}
		})
	}
}

// Nothing in these scripts refers to the composite signal once it has a
// listener, so only the signal's own bookkeeping can keep it alive.
func TestUnreferencedCompositeSignalFires(t *testing.T) {
	const timed = "[AbortSignal.timeout(20), new AbortController().signal]"
	tests := []struct {
		name, body string
	}{
		{"listener", `AbortSignal.any(` + timed + `).addEventListener("abort", () => resolve("aborted"));`},
		{"onabort", `AbortSignal.any(` + timed + `).onabort = () => resolve("aborted");`},
		{"nested", `AbortSignal.any([AbortSignal.any([AbortSignal.any(` + timed + `)])]).addEventListener("abort", () => resolve("aborted"), { once: true });`},
		{"signal option", `
			const target = new EventTarget();
			const fn = () => resolve("still listening");
			target.addEventListener("flush", fn, { signal: AbortSignal.any(` + timed + `) });
			setTimeout(() => { target.dispatchEvent(new Event("flush")); resolve("aborted"); }, 60);`},
		{"one of two listeners removed", `
			const drop = () => {};
			(() => {
				const any = AbortSignal.any(` + timed + `);
				any.addEventListener("abort", drop);
				any.addEventListener("abort", () => resolve("aborted"));
				any.removeEventListener("abort", drop);
			})();`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			if got := runWebScript(t, `return new Promise((resolve) => { `+tt.body+` });`); got != `"aborted"` {
				t.Errorf("got %s, want aborted", got)
			}
		})
	}
}

// abortWorker is a pooled engine a test renders on directly, so it can run
// the cycle collector between renders.
func abortWorker(t *testing.T, bundle string) (render func(url string) string, w *worker) {
	t.Helper()
	code, err := Compile([]byte(bundle))
	if err != nil {
		t.Fatal(err)
	}
	r := &Runtime{code: code, log: slog.New(slog.DiscardHandler), limits: DefaultLimits(), reset: "__hostReset"}
	w, err = r.boot()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(w.e.close)
	return func(url string) string {
		t.Helper()
		var buf bytes.Buffer
		out := startOutput(context.Background(), &buf, r.limits.RenderTimeout)
		st := newRenderState(context.Background(), nopLoader, out, r.log, r.limits)
		if err = w.render(context.Background(), []byte(`[{"url":"`+url+`"}]`), st); err != nil {
			t.Fatalf("render %s: %v", url, err)
		}
		if err = out.finish(); err != nil {
			t.Fatal(err)
		}
		if ok, err := r.recycle(w); !ok || err != nil {
			t.Fatalf("recycle after %s: %v, %v", url, ok, err)
		}
		return buf.String()
	}, w
}

// A module-scope signal outlives every render. The composites a render made
// from it, and their listeners, must not.
func TestModuleSignalReleasesRenderComposites(t *testing.T) {
	const bundle = `
const shutdown = new AbortController();
const refs = [];
let fired = 0;
globalThis.__render = (req) => {
  if (req.url === "/make") {
    for (let i = 0; i < 40; i++) {
      const any = AbortSignal.any([shutdown.signal, new AbortController().signal]);
      const target = new EventTarget();
      any.addEventListener("abort", () => { fired++; void any; });
      target.addEventListener("x", () => { void any; void target; }, { signal: any });
      refs.push(new WeakRef(any));
    }
  }
  if (req.url === "/abort") shutdown.abort();
  __hostWrite(JSON.stringify({ made: refs.length, alive: refs.filter((r) => r.deref()).length, fired }));
  __hostDone();
};
`
	render, w := abortWorker(t, bundle)
	if got, want := render("/make"), `{"made":40,"alive":40,"fired":0}`; got != want {
		t.Errorf("first render = %s, want %s", got, want)
	}
	w.e.collect()
	if got, want := render("/make"), `{"made":80,"alive":40,"fired":0}`; got != want {
		t.Errorf("second render = %s, want %s", got, want)
	}
	w.e.collect()
	if got, want := render("/abort"), `{"made":80,"alive":0,"fired":0}`; got != want {
		t.Errorf("abort render = %s, want %s", got, want)
	}
}

// Composites made while the bundle loads belong to the module, so a render
// ending doesn't release them.
func TestModuleCompositeSignals(t *testing.T) {
	const bundle = `
const shutdown = new AbortController();
const refs = {};
const log = [];
const make = (name, source) => {
  const any = AbortSignal.any([source]);
  refs[name] = new WeakRef(any);
  return any;
};
make("live", shutdown.signal).addEventListener("abort", () => log.push("live"));
make("unused", shutdown.signal);
(() => {
  // Nothing can abort this one: its controller is gone.
  const any = make("orphan", new AbortController().signal);
  any.addEventListener("abort", () => log.push(any));
})();
(() => {
  const any = make("removed", shutdown.signal);
  const fn = () => log.push("removed");
  any.addEventListener("abort", fn);
  any.removeEventListener("abort", fn);
})();
globalThis.__render = (req) => {
  if (req.url === "/") {
    const signal = refs.live.deref();
    const temporary = () => log.push("temporary");
    signal.addEventListener("abort", temporary);
    signal.removeEventListener("abort", temporary);
  }
  if (req.url === "/abort") shutdown.abort();
  __hostWrite(JSON.stringify({ alive: Object.keys(refs).filter((k) => refs[k].deref()), log }));
  __hostDone();
};
`
	render, w := abortWorker(t, bundle)
	for range 2 {
		w.e.collect()
		if got, want := render("/"), `{"alive":["live"],"log":[]}`; got != want {
			t.Errorf("render = %s, want %s", got, want)
		}
	}
	w.e.collect()
	if got, want := render("/abort"), `{"alive":[],"log":["live"]}`; got != want {
		t.Errorf("abort render = %s, want %s", got, want)
	}
}

// Unused composites leave no trace on a module-scope source.
func TestModuleSignalSweepsDeadComposites(t *testing.T) {
	const bundle = `
const shutdown = new AbortController();
globalThis.__render = () => {
  for (let i = 0; i < 1000; i++) AbortSignal.any([shutdown.signal]);
  __hostDone();
};
`
	render, w := abortWorker(t, bundle)
	render("/")
	w.e.collect()
	before := w.e.memoryUsed()
	for range 20 {
		render("/")
	}
	w.e.collect()
	// 20,000 links would take megabytes.
	if grew := w.e.memoryUsed() - before; grew > 64<<10 {
		t.Errorf("heap grew by %d bytes over 20 renders", grew)
	}
}
