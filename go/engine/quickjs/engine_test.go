//go:build cgo

package quickjs

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func mustEngine(t *testing.T, cfg engineConfig) *engine {
	t.Helper()
	e, err := newEngine(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.close)
	return e
}

func mustEval(t *testing.T, e *engine, src string) string {
	t.Helper()
	out, err := e.eval(src, "test.js")
	if err != nil {
		t.Fatalf("eval %q: %v", src, err)
	}
	return out
}

func evalErr(t *testing.T, e *engine, src string) error {
	t.Helper()
	_, err := e.eval(src, "test.js")
	if err == nil {
		t.Fatalf("eval %q: want error", src)
	}
	var jsErr *jsError
	if !errors.As(err, &jsErr) {
		t.Fatalf("eval %q: err = %T, want *jsError", src, err)
	}
	return err
}

func TestLinkedVersion(t *testing.T) {
	if got := version(); got != EngineVersion {
		t.Errorf("linked quickjs-ng is %q, EngineVersion = %q", got, EngineVersion)
	}
}

func TestEval(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	for src, want := range map[string]string{
		"1 + 2":                          "3",
		"[1, 2, 3].findLast(x => x < 3)": "2",
		"[3, 1, 2].toSorted().join()":    "1,2,3",
		"[1, 2, 3].with(1, 9).join()":    "1,9,3",
		"Object.hasOwn({ a: 1 }, 'a')":   "true",
		"class A { #x = 7; get x() { return this.#x } }; new A().x": "7",
		"'a\\u0000b'.length": "3",
		"undefined":          "undefined",
	} {
		if got := mustEval(t, e, src); got != want {
			t.Errorf("eval %q = %q, want %q", src, got, want)
		}
	}
	if got := mustEval(t, e, "globalThis.kept = 5; 0"); got != "0" {
		t.Errorf("got %q", got)
	}
	if got := mustEval(t, e, "kept"); got != "5" {
		t.Errorf("globals don't persist: kept = %q", got)
	}
}

func TestEvalErrors(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	if err := evalErr(t, e, "let ="); !strings.Contains(err.Error(), "SyntaxError") {
		t.Errorf("syntax error: %v", err)
	}
	err := evalErr(t, e, "function boom() { throw new Error('boom') }\nboom()")
	if !strings.Contains(err.Error(), "Error: boom") || !strings.Contains(err.Error(), "at boom") {
		t.Errorf("thrown error lacks message or stack: %v", err)
	}
	if err := evalErr(t, e, "throw 42"); !strings.Contains(err.Error(), "42") {
		t.Errorf("thrown number: %v", err)
	}
	// A thrown value whose toString throws still reports an error.
	if err := evalErr(t, e, "throw { toString() { throw new Error('inner') } }"); err == nil {
		t.Errorf("thrown object with a throwing toString: no error")
	}
	// The engine still works after an exception.
	if got := mustEval(t, e, "1"); got != "1" {
		t.Errorf("after error: %q", got)
	}
}

func TestBytecodeRoundTrip(t *testing.T) {
	a := mustEngine(t, engineConfig{})
	code, err := a.compile("globalThis.answer = [6, 7].reduce((x, y) => x * y)", "bundle.js")
	if err != nil {
		t.Fatal(err)
	}
	if len(code) == 0 {
		t.Fatal("empty bytecode")
	}
	if got := mustEval(t, a, "typeof answer"); got != "undefined" {
		t.Errorf("compile ran the script: typeof answer = %q", got)
	}

	b := mustEngine(t, engineConfig{})
	if err := b.evalBytecode(code); err != nil {
		t.Fatal(err)
	}
	if got := mustEval(t, b, "answer"); got != "42" {
		t.Errorf("answer = %q", got)
	}

	if _, err := a.compile("let =", "bad.js"); err == nil {
		t.Error("compile of a syntax error: want error")
	}
	if err := b.evalBytecode(nil); err == nil {
		t.Error("empty bytecode: want error")
	}
	thrower, err := a.compile("throw new TypeError('from bytecode')", "t.js")
	if err != nil {
		t.Fatal(err)
	}
	if err := b.evalBytecode(thrower); err == nil || !strings.Contains(err.Error(), "from bytecode") {
		t.Errorf("throwing bytecode: %v", err)
	}
}

func TestPump(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	src := `globalThis.log = [];
		Promise.resolve().then(() => log.push(1)).then(() => log.push(2));
		(async () => { await null; log.push(3) })();
		log.length`
	if got := mustEval(t, e, src); got != "0" {
		t.Errorf("jobs ran before pump: log.length = %q", got)
	}
	n, err := e.pump()
	if err != nil {
		t.Fatal(err)
	}
	if n == 0 {
		t.Error("pump ran no jobs")
	}
	if got := mustEval(t, e, "log.join()"); got != "1,3,2" {
		t.Errorf("log = %q", got)
	}
	if n, err := e.pump(); err != nil || n != 0 {
		t.Errorf("empty queue: pump = %d, %v", n, err)
	}
}

func TestHostFunctions(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	var calls []string
	if err := e.register("__echo", func(arg string) (string, error) {
		calls = append(calls, arg)
		return "go:" + arg, nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := e.register("__fail", func(string) (string, error) {
		return "", errors.New("no such loader")
	}); err != nil {
		t.Fatal(err)
	}
	if err := e.register("__panic", func(string) (string, error) {
		panic("oops")
	}); err != nil {
		t.Fatal(err)
	}

	if got := mustEval(t, e, "__echo('hi')"); got != "go:hi" {
		t.Errorf("__echo = %q", got)
	}
	if got := mustEval(t, e, "__echo()"); got != "go:" {
		t.Errorf("__echo() = %q", got)
	}
	if got := mustEval(t, e, "__echo('a\\u0000b').length"); got != "6" {
		t.Errorf("NUL in argument: length = %q", got)
	}
	if len(calls) != 3 {
		t.Errorf("calls = %q", calls)
	}
	if got := mustEval(t, e, "try { __fail('x') } catch (e) { e instanceof Error && e.message }"); got != "no such loader" {
		t.Errorf("__fail caught = %q", got)
	}
	if got := mustEval(t, e, "try { __panic() } catch (e) { e.message }"); !strings.Contains(got, "oops") {
		t.Errorf("__panic caught = %q", got)
	}
}

func TestInterrupt(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	timer := time.AfterFunc(20*time.Millisecond, e.interrupt)
	defer timer.Stop()
	// try/catch can't swallow the interrupt.
	err := evalErr(t, e, "try { for (;;) {} } catch (e) { 'caught' }")
	if !strings.Contains(err.Error(), "interrupted") {
		t.Errorf("err = %v", err)
	}
	e.clearInterrupt()
	if got := mustEval(t, e, "1 + 1"); got != "2" {
		t.Errorf("after clearInterrupt: %q", got)
	}
}

func TestMemoryLimit(t *testing.T) {
	e := mustEngine(t, engineConfig{memoryLimit: 4 << 20})
	if e.memoryUsed() <= 0 {
		t.Errorf("memoryUsed = %d", e.memoryUsed())
	}
	err := evalErr(t, e, "const a = []; for (;;) a.push(new Array(1e5).fill(1))")
	if !strings.Contains(err.Error(), "out of memory") {
		t.Errorf("err = %v", err)
	}
	if used := e.memoryUsed(); used > 4<<20 {
		t.Errorf("memoryUsed = %d, above the 4 MB limit", used)
	}
}

func TestStackLimit(t *testing.T) {
	e := mustEngine(t, engineConfig{maxStackSize: 128 << 10})
	err := evalErr(t, e, "function f() { return f() + 1 }\nf()")
	if !strings.Contains(err.Error(), "stack") {
		t.Errorf("err = %v", err)
	}
	// Deep but bounded recursion still fits.
	if got := mustEval(t, e, "function g(n) { return n && g(n - 1) + 1 }\ng(100)"); got != "100" {
		t.Errorf("g(100) = %q", got)
	}
}

func TestEngineClose(t *testing.T) {
	e, err := newEngine(engineConfig{})
	if err != nil {
		t.Fatal(err)
	}
	e.close()
	e.close()
	if _, err := e.eval("1", "x.js"); !errors.Is(err, errEngineClosed) {
		t.Errorf("eval after close = %v", err)
	}
	if _, err := e.compile("1", "x.js"); !errors.Is(err, errEngineClosed) {
		t.Errorf("compile after close = %v", err)
	}
	if err := e.evalBytecode([]byte{1}); !errors.Is(err, errEngineClosed) {
		t.Errorf("evalBytecode after close = %v", err)
	}
	if _, err := e.pump(); !errors.Is(err, errEngineClosed) {
		t.Errorf("pump after close = %v", err)
	}
	if err := e.register("f", nil); !errors.Is(err, errEngineClosed) {
		t.Errorf("register after close = %v", err)
	}
}

// Engines share nothing, so separate goroutines can each drive their own.
func TestEnginesInParallel(t *testing.T) {
	code, err := mustEngine(t, engineConfig{}).compile("globalThis.sq = n => n * n", "sq.js")
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			e, err := newEngine(engineConfig{})
			if err != nil {
				t.Error(err)
				return
			}
			defer e.close()
			if err := e.evalBytecode(code); err != nil {
				t.Error(err)
				return
			}
			for range 50 {
				out, err := e.eval("sq("+string(rune('0'+i))+")", "p.js")
				if err != nil {
					t.Error(err)
					return
				}
				if want := []string{"0", "1", "4", "9", "16", "25", "36", "49"}[i]; out != want {
					t.Errorf("engine %d: sq = %q, want %q", i, out, want)
					return
				}
			}
		})
	}
	wg.Wait()
}

func TestCall(t *testing.T) {
	e := mustEngine(t, engineConfig{})
	mustEval(t, e, "globalThis.args = null; globalThis.f = (...a) => { args = a }")
	if err := e.call("f", []byte(`[1, "x</script>", {"k": [true]}]`)); err != nil {
		t.Fatal(err)
	}
	if got := mustEval(t, e, "JSON.stringify(args)"); got != `[1,"x</script>",{"k":[true]}]` {
		t.Errorf("args = %s", got)
	}
	for fn, args := range map[string]string{
		"missing": "[]",
		"args":    "[]", // not a function
		"f":       "{}", // not an array
	} {
		if err := e.call(fn, []byte(args)); err == nil {
			t.Errorf("call(%s, %s): want error", fn, args)
		}
	}
	if err := e.call("f", []byte("[1,2,3,4,5,6,7,8,9]")); err == nil {
		t.Error("too many args: want error")
	}
	mustEval(t, e, "globalThis.g = () => { throw new Error('from g') }")
	if err := e.call("g", []byte("[]")); err == nil || !strings.Contains(err.Error(), "from g") {
		t.Errorf("throwing function: %v", err)
	}
}
