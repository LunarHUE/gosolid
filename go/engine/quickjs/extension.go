//go:build cgo

package quickjs

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Extension adds Go host functions and JS prelude code to every engine a
// [Runtime] boots. Make one with [DefineExtension] and list it in
// [Config.Extensions]:
//
//	var Markdown = quickjs.DefineExtension("markdown", func(ext *quickjs.Ext) error {
//		quickjs.HandleSync(ext, "render", func(ctx context.Context, src string) (string, error) {
//			return renderMarkdown(src), nil
//		})
//		ext.Prelude(`host.defineGlobal("markdown", { render: (s) => host.callSync("render", s) });`)
//		return nil
//	})
//
// Only DefineExtension can implement Extension, so every extension's name
// goes through the same checks.
type Extension interface {
	// Name is the namespace the extension's methods live under: method
	// "render" of extension "markdown" is "markdown.render" to the host.
	Name() string
	register(*Ext) error
}

// DefineExtension returns an Extension called name whose methods and
// preludes fn registers on the [Ext] it receives. fn runs once per
// [New]. An error from fn, an invalid name, or a method registered twice
// makes New fail.
//
// A name is 1 to 64 ASCII letters, digits, '_', '-' or '.', and must be
// unique among Config.Extensions.
func DefineExtension(name string, fn func(*Ext) error) Extension {
	return &extension{name: name, fn: fn}
}

type extension struct {
	name string
	fn   func(*Ext) error
}

func (x *extension) Name() string { return x.name }

func (x *extension) register(e *Ext) error {
	if x.fn == nil {
		return errors.New("nil register function")
	}
	return x.fn(e)
}

// Ext is what an extension's register function adds methods and preludes
// to. It is only valid during that call.
type Ext struct {
	name     string
	methods  map[string]*extMethod
	preludes []string
	err      error
	sealed   bool
}

// Name reports the extension's name.
func (e *Ext) Name() string { return e.name }

// RawHandler is a host method that takes and returns bytes as JS sent
// them, with no JSON step. See [Ext.HandleSyncRaw].
type RawHandler func(ctx context.Context, payload []byte) ([]byte, error)

type extMethod struct {
	async bool
	raw   bool
	fn    RawHandler
}

// HandleSync registers method, which the extension's prelude calls with
// host.callSync(method, arg). arg goes through JSON.stringify and is
// decoded into In; the Out fn returns is encoded as JSON and parsed back
// into a JS value. An error fn returns is thrown in JS as an Error with
// its message.
//
// The call blocks the engine until fn returns, so fn should be quick.
// ctx is the render's context (it ends at [Limits.RenderTimeout] or when
// the request goes away), or a context bounded by RenderTimeout when the
// bundle calls the method at module scope.
func HandleSync[In, Out any](e *Ext, method string, fn func(context.Context, In) (Out, error)) {
	var h RawHandler
	if fn != nil {
		h = jsonHandler(e.name+"."+method, fn)
	}
	e.handle(method, false, false, h)
}

// HandleAsync registers method, which the extension's prelude calls with
// host.call(method, arg). It returns a Promise that settles once fn, run
// on its own goroutine, returns. Encoding and errors work as in
// [HandleSync]. Async methods exist only during a render: at module scope
// the Promise rejects. fn should return once ctx ends.
func HandleAsync[In, Out any](e *Ext, method string, fn func(context.Context, In) (Out, error)) {
	var h RawHandler
	if fn != nil {
		h = jsonHandler(e.name+"."+method, fn)
	}
	e.handle(method, true, false, h)
}

// HandleSyncRaw registers method, which the extension's prelude calls
// with host.callSyncRaw(method, data). data is a string (sent as UTF-8),
// an ArrayBuffer or an ArrayBufferView; the bytes fn returns come back as
// a Uint8Array. Otherwise it works like [HandleSync].
func (e *Ext) HandleSyncRaw(method string, fn RawHandler) {
	e.handle(method, false, true, fn)
}

// HandleAsyncRaw registers method, which the extension's prelude calls
// with host.callRaw(method, data). It returns a Promise for a Uint8Array.
// Otherwise it works like [HandleAsync].
func (e *Ext) HandleAsyncRaw(method string, fn RawHandler) {
	e.handle(method, true, true, fn)
}

// Prelude adds JS that runs in every engine after the built-in Web
// globals are set up and before the prelude locks them down, so it may
// still add methods to crypto.subtle. Preludes run in the order of
// Config.Extensions, then in the order they were added.
//
// The source runs as the body of a function whose one parameter, host,
// is bound to this extension:
//
//   - host.callSync(method, arg) and host.call(method, arg) call a method
//     registered with HandleSync or HandleAsync.
//   - host.callSyncRaw(method, data) and host.callRaw(method, data) call a
//     method registered with HandleSyncRaw or HandleAsyncRaw.
//   - host.defineGlobal(name, value) freezes value and installs it as a
//     global the bundle can't replace or delete.
//
// host isn't reachable from the bundle unless the prelude hands it out.
// Prelude code is trusted: it runs before the sandbox is sealed.
func (e *Ext) Prelude(source string) {
	if e.sealed {
		panic("quickjs: Ext.Prelude called after the extension was registered")
	}
	e.preludes = append(e.preludes, source)
}

func (e *Ext) handle(method string, async, raw bool, fn RawHandler) {
	if e.sealed {
		panic("quickjs: method " + strconv.Quote(method) + " registered after the extension was registered")
	}
	switch {
	case fn == nil:
		e.fail(fmt.Errorf("method %q: nil handler", method))
	case !validName(method, false):
		e.fail(fmt.Errorf("invalid method name %q: use 1 to 64 ASCII letters, digits, '_' or '-'", method))
	case e.methods[method] != nil:
		e.fail(fmt.Errorf("method %q registered twice", method))
	default:
		e.methods[method] = &extMethod{async: async, raw: raw, fn: fn}
	}
}

func (e *Ext) fail(err error) {
	if e.err == nil {
		e.err = err
	}
}

func jsonHandler[In, Out any](key string, fn func(context.Context, In) (Out, error)) RawHandler {
	return func(ctx context.Context, payload []byte) ([]byte, error) {
		var in In
		if err := json.Unmarshal(payload, &in); err != nil {
			return nil, fmt.Errorf("%s: decode argument: %w", key, err)
		}
		out, err := fn(ctx, in)
		if err != nil {
			return nil, err
		}
		b, err := json.Marshal(out)
		if err != nil {
			return nil, fmt.Errorf("%s: encode result: %w", key, err)
		}
		return b, nil
	}
}

// validName reports whether s is 1 to 64 ASCII letters, digits, '_' and
// '-', plus '.' when dot is set. Method names can't hold a dot, so
// "<extension>.<method>" splits only one way.
func validName(s string, dot bool) bool {
	if s == "" || len(s) > 64 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case 'a' <= c && c <= 'z', 'A' <= c && c <= 'Z', '0' <= c && c <= '9', c == '_', c == '-':
		case c == '.' && dot:
		default:
			return false
		}
	}
	return true
}

// extensionSet is what New builds from Config.Extensions.
type extensionSet struct {
	methods  map[string]*extMethod // keyed "<extension>.<method>"
	preludes []compiledPrelude
}

// buildExtensions runs every extension's register function and compiles
// its preludes.
func buildExtensions(exts []Extension) (extensionSet, error) {
	set := extensionSet{methods: map[string]*extMethod{}}
	if len(exts) == 0 {
		return set, nil
	}
	seen := map[string]bool{}
	var sources []compiledPrelude
	for i, x := range exts {
		if x == nil {
			return set, fmt.Errorf("quickjs: Config.Extensions[%d] is nil", i)
		}
		name := x.Name()
		if !validName(name, true) {
			return set, fmt.Errorf("quickjs: invalid extension name %q: use 1 to 64 ASCII letters, digits, '_', '-' or '.'", name)
		}
		if seen[name] {
			return set, fmt.Errorf("quickjs: extension %q listed twice", name)
		}
		seen[name] = true
		e := &Ext{name: name, methods: map[string]*extMethod{}}
		err := x.register(e)
		e.sealed = true
		if err == nil {
			err = e.err
		}
		if err != nil {
			return set, fmt.Errorf("quickjs: extension %q: %w", name, err)
		}
		for m, h := range e.methods {
			set.methods[name+"."+m] = h
		}
		for j, src := range e.preludes {
			file := "ext:" + name
			if len(e.preludes) > 1 {
				file += "#" + strconv.Itoa(j+1)
			}
			// The function's opening brace shares a line with the source's
			// first line, so stack traces keep the source's line numbers.
			wrapped := "(function (host) {" + src + "\n})(globalThis.__qjsPrelude.extHost(" + strconv.Quote(name) + "));"
			sources = append(sources, compiledPrelude{name: file, code: []byte(wrapped)})
		}
	}
	if len(sources) == 0 {
		return set, nil
	}
	e, err := newEngine(engineConfig{})
	if err != nil {
		return set, err
	}
	defer e.close()
	for _, s := range sources {
		code, err := e.compile(string(s.code), s.name)
		if err != nil {
			return set, fmt.Errorf("quickjs: compile %s prelude: %w", s.name, err)
		}
		set.preludes = append(set.preludes, compiledPrelude{name: s.name, code: code})
	}
	return set, nil
}

// hostExt dispatches a call from an extension's host object. arg is
// "<mode> <id> <extension>.<method>\n<payload>". mode is 's' (sync) or
// 'a' (async), then 'j' (payload is JSON), 'b' (base64 bytes) or 't'
// (UTF-8 text bytes). id numbers an async call's promise and is 0 for a
// sync one. A sync call returns JSON for a JSON method and base64 for a
// raw one; an async call returns "" and settles through __hostSettle.
func (r *Runtime) hostExt(w *worker, arg string) (string, error) {
	head, payload, ok := strings.Cut(arg, "\n")
	mode, rest, ok2 := strings.Cut(head, " ")
	idText, key, ok3 := strings.Cut(rest, " ")
	if !ok || !ok2 || !ok3 || len(mode) != 2 {
		return "", errors.New("quickjs: malformed host call")
	}
	m := r.ext.methods[key]
	if m == nil {
		return "", fmt.Errorf("quickjs: no host method %q", key)
	}
	async := mode[0] == 'a'
	raw := mode[1] != 'j'
	if async != m.async || raw != m.raw {
		return "", fmt.Errorf("quickjs: host method %q must be called with host.%s", key, hostMethodFor(m))
	}
	if st := w.st; st != nil {
		if st.hostCalls >= st.maxHostCalls {
			return "", w.overLimit(ErrHostCallLimit)
		}
		st.hostCalls++
	}
	limit := r.limits.MaxHostCallBytes
	var in []byte
	switch mode[1] {
	case 'b':
		if len(payload) > base64.StdEncoding.EncodedLen(limit) {
			return "", tooLarge(key, "argument", limit)
		}
		var err error
		if in, err = base64.StdEncoding.DecodeString(payload); err != nil {
			return "", fmt.Errorf("quickjs: %s: %w", key, err)
		}
	default:
		in = []byte(payload)
	}
	if len(in) > limit {
		return "", tooLarge(key, "argument", limit)
	}

	if !async {
		ctx, cancel := w.callContext()
		defer cancel()
		out, err := invoke(ctx, key, m.fn, in)
		if err != nil {
			return "", err
		}
		if len(out) > limit {
			return "", tooLarge(key, "result", limit)
		}
		if m.raw {
			return base64.StdEncoding.EncodeToString(out), nil
		}
		return string(out), nil
	}

	st := w.st
	if st == nil {
		return "", fmt.Errorf("quickjs: %s: async host calls need a render in progress; use a sync method at module scope", key)
	}
	id, err := strconv.ParseInt(idText, 10, 64)
	if err != nil {
		return "", errors.New("quickjs: malformed host call")
	}
	st.inflight++
	ctx, results := st.ctx, st.results
	go func() {
		res := fetchResult{id: id}
		out, err := invoke(ctx, key, m.fn, in)
		if err == nil && len(out) > limit {
			err = tooLarge(key, "result", limit)
		}
		switch {
		case err != nil:
			res.payload = []byte(err.Error())
		case m.raw:
			res.ok = true
			res.payload = []byte(base64.StdEncoding.EncodeToString(out))
		default:
			res.ok = true
			res.payload = out
		}
		select {
		case results <- res:
		case <-ctx.Done():
		}
	}()
	return "", nil
}

func hostMethodFor(m *extMethod) string {
	switch {
	case m.async && m.raw:
		return "callRaw"
	case m.async:
		return "call"
	case m.raw:
		return "callSyncRaw"
	}
	return "callSync"
}

func tooLarge(key, what string, limit int) error {
	return fmt.Errorf("quickjs: %s: %s is over MaxHostCallBytes (%d)", key, what, limit)
}

// invoke runs a host method, turning a panic into an error.
func invoke(ctx context.Context, key string, fn RawHandler, in []byte) (out []byte, err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("quickjs: %s panicked: %v", key, p)
		}
	}()
	return fn(ctx, in)
}
