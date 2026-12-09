//go:build cgo

package quickjs_test

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

type pair struct{ A, B int }

// mathExt registers one method of each kind plus failing ones.
func mathExt() quickjs.Extension {
	return quickjs.DefineExtension("math", func(ext *quickjs.Ext) error {
		quickjs.HandleSync(ext, "add", func(_ context.Context, p pair) (int, error) { return p.A + p.B, nil })
		quickjs.HandleAsync(ext, "mul", func(_ context.Context, p pair) (int, error) {
			time.Sleep(time.Millisecond)
			return p.A * p.B, nil
		})
		ext.HandleSyncRaw("upper", func(_ context.Context, b []byte) ([]byte, error) { return bytes.ToUpper(b), nil })
		ext.HandleAsyncRaw("reverse", func(_ context.Context, b []byte) ([]byte, error) {
			out := slices.Clone(b)
			slices.Reverse(out)
			return out, nil
		})
		quickjs.HandleSync(ext, "fail", func(context.Context, any) (any, error) { return nil, errors.New("sync nope") })
		quickjs.HandleAsync(ext, "failAsync", func(context.Context, any) (any, error) { return nil, errors.New("async nope") })
		quickjs.HandleSync(ext, "panic", func(context.Context, any) (any, error) { panic("kaboom") })
		quickjs.HandleSync(ext, "deadline", func(ctx context.Context, _ any) (bool, error) {
			_, ok := ctx.Deadline()
			return ok, nil
		})
		ext.Prelude(`
			const early = host.call("mul", { A: 1, B: 1 });
			early.catch(() => {});
			host.defineGlobal("math", {
				add: (a, b) => host.callSync("add", { A: a, B: b }),
				mul: (a, b) => host.call("mul", { A: a, B: b }),
				upper: (s) => host.callSyncRaw("upper", s),
				reverse: (u8) => host.callRaw("reverse", u8),
				call: (m, arg) => host.callSync(m, arg),
				callAsync: (m, arg) => host.call(m, arg),
				early: () => early,
				bootDeadline: host.callSync("deadline"),
			});
		`)
		return nil
	})
}

// otherExt registers "add" too, which must not collide with math.add.
func otherExt() quickjs.Extension {
	return quickjs.DefineExtension("other.v1", func(ext *quickjs.Ext) error {
		quickjs.HandleSync(ext, "add", func(context.Context, pair) (string, error) { return "other", nil })
		ext.Prelude(`host.defineGlobal("other", { add: () => host.callSync("add", {}) });`)
		ext.Prelude(`globalThis.otherPreludes = 2;`)
		return nil
	})
}

const extensionScript = `
	const bin = new Uint8Array([9, 1, 2, 3, 9]);
	return {
		add: math.add(2, 3),
		mul: await math.mul(6, 7),
		upper: text(math.upper("abc")),
		upperBytes: text(math.upper(new TextEncoder().encode("xyz"))),
		reverse: Array.from(await math.reverse(bin.subarray(1, 4))),
		reverseIsU8: (await math.reverse(new ArrayBuffer(2))) instanceof Uint8Array,
		other: other.add(),
		otherPreludes: globalThis.otherPreludes,
		fail: await settle(() => math.call("fail")),
		failAsync: await settle(math.callAsync("failAsync")),
		panic: await settle(() => math.call("panic")),
		unknown: await settle(() => math.call("nope")),
		wrongKind: await settle(() => math.call("mul", { A: 1, B: 2 })),
		badArg: await settle(() => math.call("add", "not a pair")),
		early: await settle(math.early()),
		deadline: math.call("deadline"),
		bootDeadline: math.bootDeadline,
		hostVisible: typeof host !== "undefined" || "__qjsPrelude" in globalThis,
		mathFrozen: Object.isFrozen(math),
		mathLocked: (() => { try { globalThis.math = null; } catch {} return globalThis.math !== null; })(),
	};
`

func TestExtensionHandlers(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Extensions: []quickjs.Extension{mathExt(), otherExt()},
		Bundle:     scriptBundle(``, extensionScript),
	})
	type failure struct{ Err, Name string }
	var res struct {
		Add, Mul                                                    int
		Upper, UpperBytes, Other                                    string
		Reverse                                                     []int
		ReverseIsU8                                                 bool
		OtherPreludes                                               int
		Fail, FailAsync, Panic, Unknown, WrongKind, BadArg, Early   failure
		Deadline, BootDeadline, HostVisible, MathFrozen, MathLocked bool
	}
	runJSON(t, rt, &res)
	if res.Add != 5 || res.Mul != 42 || res.Upper != "ABC" || res.UpperBytes != "XYZ" || !res.ReverseIsU8 {
		t.Errorf("results = %+v", res)
	}
	if !slices.Equal(res.Reverse, []int{3, 2, 1}) {
		t.Errorf("reverse = %v, want [3 2 1]", res.Reverse)
	}
	if res.Other != "other" || res.OtherPreludes != 2 {
		t.Errorf("other extension: add=%q preludes=%d", res.Other, res.OtherPreludes)
	}
	for name, c := range map[string]struct {
		got  failure
		want string
	}{
		"fail":      {res.Fail, "sync nope"},
		"failAsync": {res.FailAsync, "async nope"},
		"panic":     {res.Panic, "math.panic panicked: kaboom"},
		"unknown":   {res.Unknown, `no host method "math.nope"`},
		"wrongKind": {res.WrongKind, "host.call"},
		"badArg":    {res.BadArg, "math.add: decode argument"},
		"early":     {res.Early, "need a render in progress"},
	} {
		if c.got.Name != "Error" || !strings.Contains(c.got.Err, c.want) {
			t.Errorf("%s = %+v, want an Error containing %q", name, c.got, c.want)
		}
	}
	if !res.Deadline || !res.BootDeadline {
		t.Errorf("host call contexts lack a deadline: render=%v boot=%v", res.Deadline, res.BootDeadline)
	}
	if res.HostVisible || !res.MathFrozen || !res.MathLocked {
		t.Errorf("sandbox: hostVisible=%v mathFrozen=%v mathLocked=%v", res.HostVisible, res.MathFrozen, res.MathLocked)
	}
}

func TestExtensionValidation(t *testing.T) {
	ok := func(*quickjs.Ext) error { return nil }
	add := func(_ context.Context, p pair) (int, error) { return p.A + p.B, nil }
	cases := []struct {
		name string
		exts []quickjs.Extension
		want string
	}{
		{"empty name", []quickjs.Extension{quickjs.DefineExtension("", ok)}, "invalid extension name"},
		{"space in name", []quickjs.Extension{quickjs.DefineExtension("my ext", ok)}, "invalid extension name"},
		{"long name", []quickjs.Extension{quickjs.DefineExtension(strings.Repeat("x", 65), ok)}, "invalid extension name"},
		{"duplicate extension", []quickjs.Extension{quickjs.DefineExtension("a", ok), quickjs.DefineExtension("a", ok)}, `extension "a" listed twice`},
		{"nil extension", []quickjs.Extension{nil}, "Extensions[0] is nil"},
		{"nil register", []quickjs.Extension{quickjs.DefineExtension("a", nil)}, "nil register function"},
		{"register error", []quickjs.Extension{quickjs.DefineExtension("a", func(*quickjs.Ext) error { return errors.New("no config") })}, "no config"},
		{"duplicate method", []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
			quickjs.HandleSync(e, "run", add)
			e.HandleAsyncRaw("run", func(context.Context, []byte) ([]byte, error) { return nil, nil })
			return nil
		})}, `method "run" registered twice`},
		{"dotted method", []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
			quickjs.HandleSync(e, "b.c", add)
			return nil
		})}, "invalid method name"},
		{"nil handler", []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
			quickjs.HandleAsync[pair, int](e, "run", nil)
			return nil
		})}, "nil handler"},
		{"prelude syntax error", []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
			e.Prelude("let =")
			return nil
		})}, "compile ext:a prelude"},
		{"prelude throws", []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
			e.Prelude(`throw new Error("prelude boom")`)
			return nil
		})}, "prelude boom"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := quickjs.New(quickjs.Config{Bundle: []byte(testBundle), Extensions: c.exts, Logger: quietLogger()})
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("New: err = %v, want one containing %q", err, c.want)
			}
			_, err = quickjs.Factory(quickjs.Config{Extensions: c.exts, Logger: quietLogger()})(gosolid.RuntimeConfig{Bundle: []byte(testBundle)})
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Errorf("Factory: err = %v, want one containing %q", err, c.want)
			}
		})
	}
}

func TestExtensionRegisteredLatePanics(t *testing.T) {
	var saved *quickjs.Ext
	newRuntime(t, quickjs.Config{Extensions: []quickjs.Extension{quickjs.DefineExtension("a", func(e *quickjs.Ext) error {
		saved = e
		return nil
	})}})
	defer func() {
		if recover() == nil {
			t.Error("registering after New didn't panic")
		}
	}()
	saved.HandleSyncRaw("late", func(context.Context, []byte) ([]byte, error) { return nil, nil })
}

func TestExtensionHostCallBytes(t *testing.T) {
	ext := quickjs.DefineExtension("big", func(e *quickjs.Ext) error {
		e.HandleSyncRaw("echo", func(_ context.Context, b []byte) ([]byte, error) { return b, nil })
		e.HandleSyncRaw("grow", func(_ context.Context, b []byte) ([]byte, error) { return bytes.Repeat(b, 100), nil })
		quickjs.HandleAsync(e, "json", func(_ context.Context, s string) (string, error) { return s, nil })
		e.Prelude(`host.defineGlobal("big", {
			echo: (d) => host.callSyncRaw("echo", d),
			grow: (d) => host.callSyncRaw("grow", d),
			json: (s) => host.call("json", s),
		});`)
		return nil
	})
	rt := newRuntime(t, quickjs.Config{
		Extensions: []quickjs.Extension{ext},
		Limits:     quickjs.Limits{MaxHostCallBytes: 64},
		Bundle: scriptBundle(``, `
			return {
				fits: big.echo(new Uint8Array(64)).length,
				bytesOver: await settle(() => big.echo(new Uint8Array(65))),
				textOver: await settle(() => big.echo("x".repeat(65))),
				resultOver: await settle(() => big.grow("x")),
				asyncOver: await settle(big.json("x".repeat(80))),
			};
		`),
	})
	var res struct {
		Fits                                       int
		BytesOver, TextOver, ResultOver, AsyncOver struct{ Err string }
	}
	runJSON(t, rt, &res)
	if res.Fits != 64 {
		t.Errorf("64-byte echo = %d bytes", res.Fits)
	}
	for name, f := range map[string]string{"bytes": res.BytesOver.Err, "text": res.TextOver.Err, "result": res.ResultOver.Err, "async": res.AsyncOver.Err} {
		if !strings.Contains(f, "MaxHostCallBytes (64)") {
			t.Errorf("%s over the cap: err = %q", name, f)
		}
	}
}

func TestExtensionHostCallLimit(t *testing.T) {
	var calls atomic.Int64
	ext := quickjs.DefineExtension("n", func(e *quickjs.Ext) error {
		quickjs.HandleSync(e, "inc", func(context.Context, any) (int64, error) { return calls.Add(1), nil })
		e.Prelude(`host.defineGlobal("inc", () => host.callSync("inc"))`)
		return nil
	})
	const bundle = `
globalThis.__render = (req) => {
  const n = req.url === "/flood" ? Infinity : 4;
  for (let i = 0; i < n; i++) { try { inc(); } catch {} }
  __hostWrite("ok");
  __hostDone();
};`
	rt := newRuntime(t, quickjs.Config{
		Bundle:     []byte(bundle),
		PoolSize:   1,
		Extensions: []quickjs.Extension{ext},
		Limits:     quickjs.Limits{MaxHostCallsPerRender: 5},
	})
	// Four calls a render, three renders in a row: the count resets each time.
	for range 3 {
		if got := render(t, rt, "/", noLoader); got != "ok" {
			t.Fatalf("render = %q", got)
		}
	}
	err := rt.Render(context.Background(), req("/flood"), noLoader, &strings.Builder{})
	if !errors.Is(err, quickjs.ErrHostCallLimit) {
		t.Fatalf("flood err = %v, want ErrHostCallLimit", err)
	}
	if got := calls.Load(); got != 12+5 {
		t.Errorf("handler ran %d times, want 17", got)
	}
	// The replacement engine boots with the extension.
	if got := render(t, rt, "/", noLoader); got != "ok" {
		t.Errorf("render after the limit = %q", got)
	}
}

func TestExtensionContextEndsWithRender(t *testing.T) {
	ended := make(chan error, 1)
	ext := quickjs.DefineExtension("slow", func(e *quickjs.Ext) error {
		quickjs.HandleAsync(e, "wait", func(ctx context.Context, _ any) (any, error) {
			<-ctx.Done()
			ended <- context.Cause(ctx)
			return nil, ctx.Err()
		})
		e.Prelude(`host.defineGlobal("wait", () => host.call("wait"))`)
		return nil
	})
	rt := newRuntime(t, quickjs.Config{
		Bundle:     scriptBundle(``, `await wait(); return 1;`),
		Extensions: []quickjs.Extension{ext},
		Limits:     quickjs.Limits{RenderTimeout: 100 * time.Millisecond},
	})
	err := rt.Render(context.Background(), req("/"), noLoader, &strings.Builder{})
	if !errors.Is(err, quickjs.ErrRenderTimeout) {
		t.Fatalf("err = %v, want ErrRenderTimeout", err)
	}
	select {
	case cause := <-ended:
		// The render goroutine may cancel the handler's context before the
		// deadline reaches it, so either error is right.
		if !errors.Is(cause, context.DeadlineExceeded) && !errors.Is(cause, context.Canceled) {
			t.Errorf("handler context ended with %v", cause)
		}
	case <-time.After(time.Second):
		t.Fatal("handler context never ended")
	}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		time.Sleep(20 * time.Millisecond)
		cancel()
	}()
	if err := rt.Render(ctx, req("/"), noLoader, &strings.Builder{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled render err = %v", err)
	}
	select {
	case cause := <-ended:
		if !errors.Is(cause, context.Canceled) {
			t.Errorf("handler context ended with %v after cancel", cause)
		}
	case <-time.After(time.Second):
		t.Fatal("handler context never ended after cancel")
	}
}

func TestExtensionsSurviveRecycling(t *testing.T) {
	for _, fresh := range []bool{false, true} {
		t.Run(fmt.Sprintf("fresh=%v", fresh), func(t *testing.T) {
			rt := newRuntime(t, quickjs.Config{
				PoolSize:               1,
				FreshContextPerRequest: fresh,
				Extensions:             []quickjs.Extension{mathExt(), otherExt()},
				Bundle:                 scriptBundle(``, `return [math.add(1, 2), await math.mul(2, 5), other.add()];`),
			})
			for i := range 4 {
				if got := render(t, rt, "/", noLoader); got != `[3,10,"other"]` {
					t.Fatalf("render %d = %s", i, got)
				}
			}
		})
	}
}

// A userland WebCrypto extension: crypto.subtle.sign for HMAC with a key
// that lives only in Go. Its prelude may patch crypto.subtle; the bundle
// can't.
func TestUserlandSubtleSignExtension(t *testing.T) {
	secret := []byte("server-only-secret")
	ext := quickjs.DefineExtension("webcrypto.hmac", func(e *quickjs.Ext) error {
		e.HandleAsyncRaw("sign", func(_ context.Context, data []byte) ([]byte, error) {
			m := hmac.New(sha256.New, secret)
			m.Write(data)
			return m.Sum(nil), nil
		})
		e.Prelude(`
			const stub = crypto.subtle.sign;
			const frozenInPrelude = Object.isFrozen(crypto.subtle);
			crypto.subtle.sign = function sign(algorithm, key, data) {
				const name = typeof algorithm === "string" ? algorithm : algorithm && algorithm.name;
				if (name !== "HMAC" || key !== "server-key") return stub(algorithm, key, data);
				return host.callRaw("sign", data).then((u8) => u8.buffer);
			};
			host.defineGlobal("hmacPrelude", { frozenInPrelude });
		`)
		return nil
	})
	rt := newRuntime(t, quickjs.Config{
		Extensions: []quickjs.Extension{ext},
		Bundle: scriptBundle(``, `
			"use strict";
			const sig = await crypto.subtle.sign({ name: "HMAC" }, "server-key", new TextEncoder().encode("payload"));
			let assignErr = "";
			try { crypto.subtle.sign = () => "forged"; } catch (e) { assignErr = e.name; }
			let addErr = "";
			try { crypto.subtle.extra = 1; } catch (e) { addErr = e.name; }
			return {
				sig: hex(sig),
				isBuffer: sig instanceof ArrayBuffer,
				other: await settle(crypto.subtle.sign("RSA-PSS", null, new Uint8Array(1))),
				frozenInPrelude: hmacPrelude.frozenInPrelude,
				frozenNow: Object.isFrozen(crypto.subtle) && Object.isFrozen(crypto),
				assignErr,
				addErr,
				stillSigns: hex(await crypto.subtle.sign("HMAC", "server-key", new Uint8Array(0))),
			};
		`),
	})
	var res struct {
		Sig, StillSigns, AssignErr, AddErr   string
		IsBuffer, FrozenInPrelude, FrozenNow bool
		Other                                struct{ Name string }
	}
	runJSON(t, rt, &res)
	m := hmac.New(sha256.New, secret)
	m.Write([]byte("payload"))
	if want := hex.EncodeToString(m.Sum(nil)); res.Sig != want || !res.IsBuffer {
		t.Errorf("sig = %s (buffer %v), want %s", res.Sig, res.IsBuffer, want)
	}
	m = hmac.New(sha256.New, secret)
	if want := hex.EncodeToString(m.Sum(nil)); res.StillSigns != want {
		t.Errorf("after the bundle's patch attempt sign = %s, want %s", res.StillSigns, want)
	}
	if res.Other.Name != "NotSupportedError" {
		t.Errorf("unhandled algorithm = %+v, want the built-in NotSupportedError stub", res.Other)
	}
	if res.FrozenInPrelude || !res.FrozenNow || res.AssignErr != "TypeError" || res.AddErr != "TypeError" {
		t.Errorf("freeze: prelude=%v now=%v assign=%q add=%q", res.FrozenInPrelude, res.FrozenNow, res.AssignErr, res.AddErr)
	}
}
