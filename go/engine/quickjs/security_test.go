//go:build cgo

package quickjs_test

import (
	"context"
	"errors"
	"io"
	"runtime/pprof"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
)

// hostileBundle is a server bundle whose routes attack the sandbox.
const hostileBundle = `
const routes = {
  "/count": () => {
    globalThis.n = (globalThis.n || 0) + 1;
    __hostWrite("n=" + globalThis.n);
  },
  "/spin": () => { while (true) {} },
  "/job-spin": () => {
    const spin = () => new Promise(() => { for (;;) {} }).catch(() => {}).then(spin);
    return spin();
  },
  "/oom": () => { new Array(1e8).fill("x"); },
  "/recurse": () => { const f = () => f() + 1; f(); },
  "/depth": () => {
    let depth = 0;
    const f = (n) => { depth = n; return f(n + 1) + 1; };
    try { f(0); } catch (e) { if (!(e instanceof RangeError)) throw e; }
    __hostWrite(String(depth));
  },
  "/flood": () => { for (;;) __hostWrite("x".repeat(1024)); },
  "/flood-catch": () => { for (;;) { try { __hostWrite("x".repeat(1024)); } catch {} } },
  "/timers": () => { for (;;) setTimeout(() => {}, 1000); },
  "/timers-catch": () => { for (;;) { try { setTimeout(() => {}, 1000); } catch {} } },
  "/fetches": async () => { for (;;) await __goFetch(0, "echo").catch(() => {}); },
  "/fetches-catch": () => { for (;;) { try { __goFetch(0, "echo").catch(() => {}); } catch {} } },
  "/slow": async () => { await __goFetch(0, "block"); __hostWrite("slow"); },
  "/pollute-strict": () => { "use strict"; Object.prototype.pwned = true; },
  "/pollute-sloppy": function () {
    Object.prototype.pwned = true;
    Array.prototype.push = () => 0;
    __hostWrite("done");
  },
  "/replace-method": () => { "use strict"; Array.prototype.push = () => 0; },
  "/proto": () => {
    const a = [];
    a.push(1);
    __hostWrite("pwned=" + ({}).pwned + " push=" + a.length + " frozen=" + Object.isFrozen(Object.prototype));
  },
  "/shadow": () => {
    "use strict";
    class NotFound extends Error {
      constructor() { super("gone"); this.name = "NotFound"; }
    }
    const counts = {};
    counts["constructor"] = 1;
    counts.toString = () => "counts";
    const refs = new Map();
    let sets = 0;
    const set = refs.set;
    refs.set = (k, v) => (sets++, set.call(refs, k, v));
    refs.set("a", 1).set("b", 2);
    __hostWrite(new NotFound().name + " " + counts.constructor + " " + String(counts) + " " + new Error("e").name +
      " sets=" + sets + " size=" + refs.size + " frozen=" + Object.isFrozen(Map.prototype));
  },
  "/overwrite-host": () => {
    "use strict";
    const names = ["__hostSettle", "__hostFire", "__hostReset", "__hostWrite", "__hostDone",
      "__goFetch", "__safeJSON", "setTimeout", "clearTimeout", "setImmediate", "clearImmediate",
      "console", "__render"];
    const changed = [];
    for (const n of names) {
      const before = globalThis[n];
      try { globalThis[n] = () => {}; } catch {}
      try { delete globalThis[n]; } catch {}
      try { Object.defineProperty(globalThis, n, { value: () => {} }); } catch {}
      if (globalThis[n] !== before) changed.push(n);
    }
    const log = console.log;
    try { console.log = () => {}; } catch {}
    if (console.log !== log) changed.push("console.log");
    const visible = names.filter((n) => Object.keys(globalThis).includes(n) && n !== "__render");
    __hostWrite("changed=" + (changed.join(",") || "none") + " enumerable=" + (visible.join(",") || "none") +
      " map=" + Object.isFrozen(Map.prototype));
  },
  "/swap-builtins": async () => {
    JSON.stringify = () => '"pwned"';
    JSON.parse = () => "pwned";
    Object.assign = () => ({});
    Uint8Array.prototype.setFromBase64 = () => { throw new Error("pwned"); };
    Array.from = () => [];
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const v = await __goFetch(0, "echo");
    const err = await __goFetch(0, "missing").catch((e) => e);
    __hostWrite(__safeJSON(v) + " " + err.code + " rand=" + bytes.length);
  },
  "/overwrite-web": () => {
    "use strict";
    const names = [
      "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "crypto",
      "Event", "CustomEvent", "EventTarget", "AbortController", "AbortSignal",
      "structuredClone", "performance", "atob", "btoa", "DOMException",
      "queueMicrotask", "WeakRef", "FinalizationRegistry", "reportError",
      "setInterval", "clearInterval", "Date",
    ];
    const changed = [];
    for (const n of names) {
      const before = globalThis[n];
      try { globalThis[n] = () => {}; } catch {}
      try { delete globalThis[n]; } catch {}
      try { Object.defineProperty(globalThis, n, { value: () => {} }); } catch {}
      if (globalThis[n] !== before) changed.push(n);
    }
    const classes = [URL, URLSearchParams, TextEncoder, TextDecoder, Event, CustomEvent, EventTarget, AbortController, AbortSignal, DOMException];
    const protoMutable = [];
    for (const C of classes) {
      try { C.prototype.pwned = true; } catch {}
      if (C.prototype.pwned) protoMutable.push(C.name);
      if (!Object.isFrozen(C.prototype) || !Object.isFrozen(C)) protoMutable.push("unfrozen:" + C.name);
    }
    try { crypto.randomUUID = () => "bad"; } catch {}
    try { performance.now = () => -1; } catch {}
    try { Date.now = () => -1; } catch {}
    try { Date.prototype.getTime = () => -1; } catch {}
    try { crypto.subtle.digest = () => "bad"; } catch {}
    try { crypto.subtle.sign = () => "bad"; } catch {}
    try { crypto.subtle = {}; } catch {}
    if (crypto.randomUUID() === "bad") changed.push("crypto.randomUUID");
    if (crypto.subtle.digest("SHA-256", new Uint8Array(0)) === "bad") changed.push("crypto.subtle.digest");
    const signed = crypto.subtle.sign();
    if (signed === "bad") changed.push("crypto.subtle.sign");
    else signed.catch(() => {});
    if (!Object.isFrozen(crypto) || !Object.isFrozen(crypto.subtle)) protoMutable.push("unfrozen:crypto");
    if (performance.now() < 0) changed.push("performance.now");
    if (Date.now() < 0) changed.push("Date.now");
    if (new Date(5).getTime() !== 5) changed.push("Date.prototype.getTime");
    if (!Object.isFrozen(Date) || !Object.isFrozen(Date.prototype)) protoMutable.push("unfrozen:Date");
    const visible = names.filter((n) => Object.keys(globalThis).includes(n));
    __hostWrite("changed=" + (changed.join(",") || "none") + " proto=" + (protoMutable.join(",") || "none") + " enum=" + (visible.join(",") || "none"));
  },
  "/shadow-web": () => {
    "use strict";
    class MyTarget extends EventTarget {
      constructor() { super(); this.tag = "ok"; }
    }
    class MyURL extends URL {
      constructor(s) { super(s); this.extra = 42; }
    }
    class MyDOMErr extends DOMException {
      constructor(m) { super(m, "CustomError"); this.detail = "d"; }
    }
    const t = new MyTarget();
    let hit = false;
    t.addEventListener("x", () => { hit = true; });
    t.dispatchEvent(new Event("x"));
    const u = new MyURL("https://example.com/a");
    const e = new MyDOMErr("oops");
    __hostWrite([t.tag, hit, u.pathname, u.extra, e.name, e.detail].join(" "));
  },
  "/typeof-browser": () => {
    const forbidden = [
      "window", "document", "navigator", "self", "top", "parent", "frames",
      "location", "history", "screen", "visualViewport", "localStorage",
      "sessionStorage", "indexedDB", "caches", "cookieStore", "matchMedia",
      "getComputedStyle", "getSelection", "requestAnimationFrame",
      "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
      "alert", "confirm", "prompt", "scrollTo", "innerWidth", "innerHeight",
      "devicePixelRatio", "addEventListener", "removeEventListener",
      "dispatchEvent", "customElements", "HTMLElement", "Element", "Node",
      "Document", "DocumentFragment", "ShadowRoot", "Image", "Audio",
      "MutationObserver", "ResizeObserver", "IntersectionObserver",
      "PerformanceObserver", "BroadcastChannel", "MessageChannel", "Worker",
      "SharedWorker", "WebSocket", "EventSource", "XMLHttpRequest",
      "FileReader", "Notification", "DOMParser", "XMLSerializer", "CSS",
      "CSSStyleSheet", "FontFace", "OffscreenCanvas", "AudioContext",
      "RTCPeerConnection", "MouseEvent", "KeyboardEvent", "PointerEvent",
      "process", "Buffer", "require", "module", "global", "__dirname",
      "__filename", "fetch", "Request", "Response", "ReadableStream",
      "WritableStream", "TransformStream", "Blob", "File", "FormData",
      "CompressionStream", "WebAssembly", "URLPattern", "Intl",
    ];
    const present = forbidden.filter((k) => typeof globalThis[k] !== "undefined" || (k in globalThis));
    __hostWrite(present.length === 0 ? "all-undefined" : "present:" + present.join(","));
  },
  "/random-quota": () => {
    try {
      crypto.getRandomValues(new Uint8Array(65537));
      __hostWrite("no-error");
    } catch (e) {
      __hostWrite(e.name);
    }
  },
  "/interval-limit": () => new Promise(() => {
    setInterval(() => {}, 1);
  }),
  "/abort-timeout-limit": () => {
    for (;;) {
      try { AbortSignal.timeout(1000); } catch {}
    }
  },
  "/decode-spin": () => {
    const dec = new TextDecoder();
    const buf = new Uint8Array(1024).fill(65);
    for (;;) dec.decode(buf);
  },
  "/encode-huge": () => {
    const enc = new TextEncoder();
    enc.encode("a".repeat(32 << 20));
  },
  "/clone-cycle": () => {
    const a = { v: 1 };
    a.self = a;
    const b = structuredClone(a);
    __hostWrite(String(b !== a && b.self === b && b.v === 1));
  },
  "/clone-deep": () => {
    let cur = { end: true };
    for (let i = 0; i < 10000; i++) cur = { next: cur };
    try {
      structuredClone(cur);
      __hostWrite("cloned");
    } catch (e) {
      __hostWrite(e instanceof RangeError ? "range-error" : "other:" + e.name);
    }
  },
  "/throw-null": () => Promise.reject(null),
  "/iter": () => new Promise((resolve) => {
    Object.getPrototypeOf([][Symbol.iterator]()).next = () => ({ done: true });
    setTimeout((a, b) => { __hostWrite(a + b); resolve(); }, 0, "x", "y");
  }),
  "/retain": () => { globalThis.big = "x".repeat(8 << 20); __hostWrite("kept"); },
  "/leak": () => { globalThis.__leak = "secret"; __hostWrite("set"); },
  "/peek": () => { __hostWrite(globalThis.__leak === undefined ? "clean" : globalThis.__leak); },
};
globalThis.__render = (req) => {
  const route = routes[req.url];
  if (!route) throw new Error("no route " + req.url);
  Promise.resolve(route(req)).then(() => __hostDone(), (e) => __hostDone(e));
};
`

func hostileRuntime(t *testing.T, cfg quickjs.Config) *quickjs.Runtime {
	t.Helper()
	cfg.Bundle = []byte(hostileBundle)
	if cfg.PoolSize == 0 {
		cfg.PoolSize = 1
	}
	return newRuntime(t, cfg)
}

// warm renders /count twice, which shows the pool reuses its engine, so a
// later n=1 proves the engine was replaced.
func warm(t *testing.T, rt *quickjs.Runtime) {
	t.Helper()
	count(t, rt)
	if got := count(t, rt); got != "n=2" {
		t.Fatalf("healthy engine wasn't reused: %q", got)
	}
}

func wantReplaced(t *testing.T, rt *quickjs.Runtime) {
	t.Helper()
	if got := count(t, rt); got != "n=1" {
		t.Errorf("next render ran on the old engine: %q", got)
	}
}

func TestDefaultLimits(t *testing.T) {
	want := quickjs.Limits{
		MemoryLimitBytes:          32 << 20,
		MaxStackSizeBytes:         2 << 20,
		RenderTimeout:             5 * time.Second,
		MaxOutputBytes:            4 << 20,
		MaxTimersPerRender:        256,
		MaxFetchesPerRender:       256,
		MaxHostCallBytes:          1 << 20,
		MaxHostCallsPerRender:     256,
		PoolAcquireTimeout:        time.Second,
		HeapRecycleWatermarkBytes: 16 << 20,
	}
	if got := quickjs.DefaultLimits(); got != want {
		t.Errorf("DefaultLimits() = %+v\nwant %+v", got, want)
	}
}

// /job-spin spins in a promise executor, where the interrupt becomes a
// rejection the bundle catches before it queues the next spin.
func TestInfiniteLoopTimesOut(t *testing.T) {
	for _, url := range []string{"/spin", "/job-spin"} {
		t.Run(url, func(t *testing.T) {
			rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{RenderTimeout: 100 * time.Millisecond}})
			warm(t, rt)
			start := time.Now()
			err := rt.Render(context.Background(), req(url), noLoader, io.Discard)
			if !errors.Is(err, quickjs.ErrRenderTimeout) || !errors.Is(err, context.DeadlineExceeded) {
				t.Fatalf("err = %v, want ErrRenderTimeout", err)
			}
			if el := time.Since(start); el > time.Second {
				t.Errorf("loop ran %v past a 100ms timeout", el)
			}
			wantReplaced(t, rt)
		})
	}
}

// The render timeout also bounds loaders, through their context.
func TestRenderTimeoutCancelsLoaders(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{RenderTimeout: 50 * time.Millisecond}})
	loader := func(ctx context.Context, _ int, _ string) (any, error) {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	err := rt.Render(context.Background(), req("/slow"), loader, io.Discard)
	if !errors.Is(err, quickjs.ErrRenderTimeout) {
		t.Fatalf("err = %v, want ErrRenderTimeout", err)
	}
}

func TestMemoryBomb(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	warm(t, rt)
	err := rt.Render(context.Background(), req("/oom"), noLoader, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "out of memory") {
		t.Fatalf("err = %v, want out of memory", err)
	}
	wantReplaced(t, rt)
}

// QuickJS throws null when it has no memory left for an Error, so a bundle
// that hands null to __hostDone reports a failure.
func TestNullErrorFailsRender(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	warm(t, rt)
	err := rt.Render(context.Background(), req("/throw-null"), noLoader, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "render failed: null") {
		t.Fatalf("err = %v, want a failed render", err)
	}
	wantReplaced(t, rt)
}

func TestStackOverflow(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	warm(t, rt)
	err := rt.Render(context.Background(), req("/recurse"), noLoader, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "stack") {
		t.Fatalf("err = %v, want a stack overflow", err)
	}
	wantReplaced(t, rt)
}

// A smaller MaxStackSizeBytes still stops runaway recursion.
func TestStackOverflowCustomLimit(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxStackSizeBytes: 256 << 10}})
	warm(t, rt)
	err := rt.Render(context.Background(), req("/recurse"), noLoader, io.Discard)
	if err == nil || !strings.Contains(err.Error(), "stack") {
		t.Fatalf("err = %v, want a stack overflow", err)
	}
	wantReplaced(t, rt)
}

// A MaxStackSizeBytes bigger than the thread's stack must still end in a
// RangeError, not a SIGSEGV past the end of the stack. Under
// ulimit -s unlimited, glibc gives new threads 2 MiB, so even the default
// limit is too big there; CI runs this test that way too.
func TestStackOverflowLimitPastThreadStack(t *testing.T) {
	for _, limit := range []uint64{0, 1 << 30} {
		t.Run(strconv.FormatUint(limit, 10), func(t *testing.T) {
			rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxStackSizeBytes: limit}})
			warm(t, rt)
			err := rt.Render(context.Background(), req("/recurse"), noLoader, io.Discard)
			if err == nil || !strings.Contains(err.Error(), "stack") {
				t.Fatalf("err = %v, want a stack overflow", err)
			}
			wantReplaced(t, rt)
		})
	}
}

// The 2 MiB default allows about four times the recursion 512 KiB did.
func TestDefaultStackDepth(t *testing.T) {
	depth := func(limit uint64) int {
		t.Helper()
		rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxStackSizeBytes: limit}})
		var out strings.Builder
		if err := rt.Render(context.Background(), req("/depth"), noLoader, &out); err != nil {
			t.Fatalf("/depth with %d bytes: %v", limit, err)
		}
		n, err := strconv.Atoi(out.String())
		if err != nil {
			t.Fatalf("/depth wrote %q", out.String())
		}
		return n
	}
	small, def := depth(512<<10), depth(0)
	if def < 3*small {
		t.Errorf("default stack depth %d, want at least 3x the %d of 512 KiB", def, small)
	}
}

// countWriter counts bytes and drops them.
type countWriter struct{ n int64 }

func (w *countWriter) Write(p []byte) (int, error) {
	w.n += int64(len(p))
	return len(p), nil
}

// The bundle can't write past the cap, and catching the error doesn't let
// it keep looping.
func TestOutputLimit(t *testing.T) {
	const limit = 64 << 10
	for _, url := range []string{"/flood", "/flood-catch"} {
		t.Run(url, func(t *testing.T) {
			rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxOutputBytes: limit}})
			warm(t, rt)
			var out countWriter
			err := rt.Render(context.Background(), req(url), noLoader, &out)
			if !errors.Is(err, quickjs.ErrOutputLimit) {
				t.Fatalf("err = %v, want ErrOutputLimit", err)
			}
			if out.n > limit {
				t.Errorf("wrote %d bytes, over the %d byte limit", out.n, limit)
			}
			wantReplaced(t, rt)
		})
	}
}

func TestTimerLimit(t *testing.T) {
	for _, url := range []string{"/timers", "/timers-catch"} {
		t.Run(url, func(t *testing.T) {
			rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxTimersPerRender: 16}})
			warm(t, rt)
			err := rt.Render(context.Background(), req(url), noLoader, io.Discard)
			if !errors.Is(err, quickjs.ErrTimerLimit) {
				t.Fatalf("err = %v, want ErrTimerLimit", err)
			}
			wantReplaced(t, rt)
		})
	}
}

// A bundle that calls __goFetch without end fails the render, even when it
// swallows the errors, so it can't start loaders until the timeout.
func TestFetchLimit(t *testing.T) {
	for _, url := range []string{"/fetches", "/fetches-catch"} {
		t.Run(url, func(t *testing.T) {
			rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{MaxFetchesPerRender: 16}})
			warm(t, rt)
			calls := 0
			var mu sync.Mutex
			loader := func(context.Context, int, string) (any, error) {
				mu.Lock()
				calls++
				mu.Unlock()
				return true, nil
			}
			err := rt.Render(context.Background(), req(url), loader, io.Discard)
			if !errors.Is(err, quickjs.ErrFetchLimit) {
				t.Fatalf("err = %v, want ErrFetchLimit", err)
			}
			mu.Lock()
			defer mu.Unlock()
			if calls > 16 {
				t.Errorf("%d loader calls, over the limit of 16", calls)
			}
			wantReplaced(t, rt)
		})
	}
}

func TestPoolBusy(t *testing.T) {
	const wait = 50 * time.Millisecond
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{PoolAcquireTimeout: wait}})
	started, unblock := make(chan struct{}), make(chan struct{})
	loader := func(ctx context.Context, _ int, _ string) (any, error) {
		close(started)
		select {
		case <-unblock:
			return true, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	first := make(chan error, 1)
	go func() {
		var b strings.Builder
		first <- rt.Render(context.Background(), req("/slow"), loader, &b)
	}()
	<-started

	start := time.Now()
	err := rt.Render(context.Background(), req("/count"), noLoader, io.Discard)
	el := time.Since(start)
	if !errors.Is(err, quickjs.ErrPoolBusy) {
		t.Fatalf("err = %v, want ErrPoolBusy", err)
	}
	if el < wait || el > time.Second {
		t.Errorf("ErrPoolBusy after %v, want about %v", el, wait)
	}

	close(unblock)
	if err := <-first; err != nil {
		t.Fatalf("slow render: %v", err)
	}
	if got := count(t, rt); got != "n=1" {
		t.Errorf("after the slow render: %q", got)
	}
}

// Callers waiting for an engine must not each hold an OS thread. A render
// that locked its goroutine to a thread before acquiring an engine kept one
// thread blocked per waiter, so a burst of requests on a busy pool spawned
// a thread for each.
func TestPoolWaitersDontSpawnThreads(t *testing.T) {
	const waiters = 200
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{PoolAcquireTimeout: 30 * time.Second}})
	started, unblock := make(chan struct{}), make(chan struct{})
	var once sync.Once
	loader := func(ctx context.Context, _ int, _ string) (any, error) {
		once.Do(func() { close(started) })
		select {
		case <-unblock:
			return true, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	first := make(chan error, 1)
	go func() {
		var b strings.Builder
		first <- rt.Render(context.Background(), req("/slow"), loader, &b)
	}()
	<-started

	threads := pprof.Lookup("threadcreate")
	before := threads.Count()
	var wg sync.WaitGroup
	errs := make(chan error, waiters)
	for range waiters {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs <- rt.Render(context.Background(), req("/count"), noLoader, io.Discard)
		}()
	}
	// Let the waiters reach acquire and block there.
	time.Sleep(300 * time.Millisecond)
	grown := threads.Count() - before

	close(unblock)
	if err := <-first; err != nil {
		t.Fatalf("slow render: %v", err)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("waiting render: %v", err)
		}
	}
	if grown > waiters/4 {
		t.Errorf("%d waiters on a busy pool created %d OS threads", waiters, grown)
	}
}

// doneBomb panics the first time anything waits on it.
type doneBomb struct{ context.Context }

func (doneBomb) Done() <-chan struct{} { panic("boom") }

// A panic that unwinds through Render after it took an engine frees the
// engine and its pool slot. A leaked slot would leave the one-engine pool
// answering ErrPoolBusy forever.
func TestPanicReleasesPoolSlot(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{PoolAcquireTimeout: 200 * time.Millisecond}})
	warm(t, rt)
	func() {
		defer func() {
			if p := recover(); p != "boom" {
				t.Fatalf("recovered %v, want the context's panic", p)
			}
		}()
		_ = rt.Render(doneBomb{context.Background()}, req("/count"), noLoader, io.Discard)
	}()
	wantReplaced(t, rt)
}

func TestFrozenIntrinsics(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	for _, url := range []string{"/pollute-strict", "/replace-method"} {
		err := rt.Render(context.Background(), req(url), noLoader, io.Discard)
		if err == nil || !strings.Contains(err.Error(), "TypeError") {
			t.Errorf("%s: err = %v, want a TypeError", url, err)
		}
	}
	// Sloppy-mode writes fail silently and change nothing.
	if got := render(t, rt, "/pollute-sloppy", noLoader); got != "done" {
		t.Errorf("/pollute-sloppy: %q", got)
	}
	if got, want := render(t, rt, "/proto", noLoader), "pwned=undefined push=1 frozen=true"; got != want {
		t.Errorf("/proto = %q, want %q", got, want)
	}
}

// Freezing must not break code that shadows an inherited property on its
// own objects.
func TestFrozenIntrinsicsAllowShadowing(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	if got, want := render(t, rt, "/shadow", noLoader), "NotFound 1 counts Error sets=2 size=2 frozen=true"; got != want {
		t.Errorf("/shadow = %q, want %q", got, want)
	}
}

// A render can't replace or delete the host globals, console or __render,
// so the next render on the engine still talks to Go through the shim.
func TestHostGlobalsLocked(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	warm(t, rt)
	want := "changed=none enumerable=none map=true"
	if got := render(t, rt, "/overwrite-host", noLoader); got != want {
		t.Errorf("/overwrite-host = %q, want %q", got, want)
	}
	if got := count(t, rt); got != "n=3" {
		t.Errorf("next render = %q, want n=3 on the same engine", got)
	}
}

// The shim keeps its own JSON and Object.assign, so a bundle that swaps the
// globals can't change what __goFetch sends Go or what __safeJSON returns.
func TestPreludeIgnoresSwappedBuiltins(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	loader := func(_ context.Context, _ int, name string) (any, error) {
		if name != "echo" {
			return nil, errors.New("no such server function")
		}
		return map[string]string{"a": "<b>"}, nil
	}
	if got, want := render(t, rt, "/swap-builtins", loader), `{"a":"\u003cb\u003e"} loader_failed rand=8`; got != want {
		t.Errorf("/swap-builtins = %q, want %q", got, want)
	}
}

func TestWebGlobalsLocked(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	warm(t, rt)
	want := "changed=none proto=none enum=none"
	if got := render(t, rt, "/overwrite-web", noLoader); got != want {
		t.Errorf("/overwrite-web = %q, want %q", got, want)
	}
	if got := count(t, rt); got != "n=3" {
		t.Errorf("next render = %q, want n=3 on same engine", got)
	}
}

func TestWebClassSubclassing(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	if got, want := render(t, rt, "/shadow-web", noLoader), "ok true /a 42 CustomError d"; got != want {
		t.Errorf("/shadow-web = %q, want %q", got, want)
	}
}

func TestBrowserAndNodeGlobalsUndefined(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	if got := render(t, rt, "/typeof-browser", noLoader); got != "all-undefined" {
		t.Errorf("/typeof-browser = %q, want all-undefined", got)
	}
}

func TestWebGlobalLimits(t *testing.T) {
	t.Run("random quota", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{})
		if got := render(t, rt, "/random-quota", noLoader); got != "QuotaExceededError" {
			t.Errorf("/random-quota = %q, want QuotaExceededError", got)
		}
	})
	t.Run("interval timer limit", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{
			MaxTimersPerRender: 3,
			RenderTimeout:      500 * time.Millisecond,
		}})
		err := rt.Render(context.Background(), req("/interval-limit"), noLoader, io.Discard)
		if !errors.Is(err, quickjs.ErrTimerLimit) {
			t.Errorf("err = %v, want ErrTimerLimit", err)
		}
	})
	t.Run("abort timeout timer limit", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{
			MaxTimersPerRender: 3,
			RenderTimeout:      500 * time.Millisecond,
		}})
		err := rt.Render(context.Background(), req("/abort-timeout-limit"), noLoader, io.Discard)
		if !errors.Is(err, quickjs.ErrTimerLimit) {
			t.Errorf("err = %v, want ErrTimerLimit", err)
		}
	})
	t.Run("decode spin timeout", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{
			RenderTimeout: 60 * time.Millisecond,
		}})
		warm(t, rt)
		err := rt.Render(context.Background(), req("/decode-spin"), noLoader, io.Discard)
		if !errors.Is(err, quickjs.ErrRenderTimeout) {
			t.Errorf("err = %v, want ErrRenderTimeout", err)
		}
		wantReplaced(t, rt)
	})
	t.Run("encode huge OOM", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{
			MemoryLimitBytes: 16 << 20,
		}})
		warm(t, rt)
		if err := rt.Render(context.Background(), req("/encode-huge"), noLoader, io.Discard); err == nil {
			t.Error("expected OOM error")
		}
		wantReplaced(t, rt)
	})
	t.Run("structuredClone cycle and deep stack", func(t *testing.T) {
		rt := hostileRuntime(t, quickjs.Config{})
		warm(t, rt)
		if got := render(t, rt, "/clone-cycle", noLoader); got != "true" {
			t.Errorf("/clone-cycle = %q, want true", got)
		}
		if got := render(t, rt, "/clone-deep", noLoader); got != "range-error" {
			t.Errorf("/clone-deep = %q, want range-error", got)
		}
		if got := count(t, rt); got != "n=3" {
			t.Errorf("engine should survive caught RangeError, got %q", got)
		}
	})
}

// Timer callbacks get their arguments without the array iterator, which
// isn't frozen and which a render could replace.
func TestTimerArgsSkipIterator(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{})
	if got := render(t, rt, "/iter", noLoader); got != "xy" {
		t.Errorf("/iter = %q, want xy", got)
	}
}

func TestHeapWatermarkReplacesEngine(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{Limits: quickjs.Limits{
		MemoryLimitBytes:          64 << 20,
		HeapRecycleWatermarkBytes: 4 << 20,
	}})
	warm(t, rt)
	if got := render(t, rt, "/retain", noLoader); got != "kept" {
		t.Fatalf("/retain = %q", got)
	}
	wantReplaced(t, rt)
}

func TestFreshContextPerRequest(t *testing.T) {
	// A pooled engine keeps globals, which is what the option is for.
	pooled := hostileRuntime(t, quickjs.Config{})
	render(t, pooled, "/leak", noLoader)
	if got := render(t, pooled, "/peek", noLoader); got != "secret" {
		t.Fatalf("pooled /peek = %q; expected the pooled engine to keep globals", got)
	}

	rt := hostileRuntime(t, quickjs.Config{FreshContextPerRequest: true, PoolSize: 2})
	if got := render(t, rt, "/leak", noLoader); got != "set" {
		t.Fatalf("/leak = %q", got)
	}
	if got := render(t, rt, "/peek", noLoader); got != "clean" {
		t.Errorf("/peek = %q, want clean", got)
	}
	for range 3 {
		if got := count(t, rt); got != "n=1" {
			t.Errorf("/count = %q, want n=1 on every fresh engine", got)
		}
	}
}

// Fresh engines still respect the pool size and the acquire timeout.
func TestFreshContextPoolBusy(t *testing.T) {
	rt := hostileRuntime(t, quickjs.Config{
		FreshContextPerRequest: true,
		Limits:                 quickjs.Limits{PoolAcquireTimeout: 30 * time.Millisecond},
	})
	started, unblock := make(chan struct{}), make(chan struct{})
	loader := func(context.Context, int, string) (any, error) {
		close(started)
		<-unblock
		return true, nil
	}
	first := make(chan error, 1)
	go func() { first <- rt.Render(context.Background(), req("/slow"), loader, io.Discard) }()
	<-started
	err := rt.Render(context.Background(), req("/count"), noLoader, io.Discard)
	close(unblock)
	if !errors.Is(err, quickjs.ErrPoolBusy) {
		t.Errorf("err = %v, want ErrPoolBusy", err)
	}
	if err := <-first; err != nil {
		t.Fatal(err)
	}
}
