//go:build cgo

// Package quickjs is the default [gosolid.Runtime]: it renders the Solid
// server bundle (dist/ssr.js) inside pooled quickjs-ng engines.
//
// Each engine runs prelude.js, then the bundle, which must define
// globalThis.__render(request). Render calls it and runs an event loop
// until the bundle calls __hostDone: it settles __goFetch promises as Go
// loaders finish and fires timers. A separate goroutine streams every
// __hostWrite chunk to the response, flushing after each one, so a slow
// client never holds an engine.
//
// The package needs cgo; package gosolid does not.
package quickjs

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"runtime"
	"slices"
	"sync"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs/clib"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed prelude/*.js
var preludeFS embed.FS

var preludeOrder = []string{
	"prelude/host.js",
	"prelude/clock.js",
	"prelude/events.js",
	"prelude/encoding.js",
	"prelude/url.js",
	"prelude/crypto.js",
	"prelude/misc.js",
	collatorPrelude,
	"prelude/ext.js",
	lockdownPrelude,
}

// collatorPrelude defines Intl.Collator. Engines without a [Collator] skip it.
const collatorPrelude = "prelude/collator.js"

// lockdownPrelude seals the sandbox. Extension preludes run just before it.
const lockdownPrelude = "prelude/lockdown.js"

type compiledPrelude struct {
	name string
	code []byte
}

// loadPreludeBytecode compiles every prelude script to QuickJS bytecode once
// per process so engine boots (including FreshContextPerRequest) skip parsing
// while preserving per-file stack frames.
var loadPreludeBytecode = sync.OnceValues(func() ([]compiledPrelude, error) {
	e, err := newEngine(engineConfig{})
	if err != nil {
		return nil, err
	}
	defer e.close()
	out := make([]compiledPrelude, 0, len(preludeOrder))
	for _, name := range preludeOrder {
		src, err := preludeFS.ReadFile(name)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", name, err)
		}
		code, err := e.compile(string(src), name)
		if err != nil {
			return nil, fmt.Errorf("compile %s: %w", name, err)
		}
		out = append(out, compiledPrelude{name: name, code: code})
	}
	return out, nil
})

// Errors returned by Render.
var (
	ErrClosed = errors.New("quickjs: runtime closed")
	// ErrStalled means the bundle neither called __hostDone nor left a
	// fetch or timer that could wake it: it awaits a promise nothing will
	// settle.
	ErrStalled = errors.New("quickjs: render stalled with no pending fetches or timers")
)

// EngineVersion is the quickjs-ng version this runtime embeds.
const EngineVersion = clib.Version

// Config configures a [Runtime]. Set Bundle or Bytecode.
type Config struct {
	// Bundle is the server bundle source. New compiles it once and every
	// engine loads the bytecode.
	Bundle []byte
	// Bytecode is a bundle precompiled with [Compile] by this build of the
	// package. It is used instead of Bundle when set. QuickJS doesn't
	// validate bytecode, so it must never come from an untrusted source.
	Bytecode []byte
	// PoolSize caps how many engines exist at once. Defaults to GOMAXPROCS.
	PoolSize int
	// Logger receives console output from JS and loader errors that the
	// page sees only as a safe code. Defaults to slog.Default().
	Logger *slog.Logger
	// Limits are the memory, stack, time, output, timer and pool ceilings.
	// Zero fields take their values from [DefaultLimits].
	Limits Limits
	// FreshContextPerRequest gives every render a new engine, loaded from
	// the bundle's bytecode, and destroys it afterward, so no JS state
	// survives from one request to the next. It costs an engine boot per
	// render. PoolSize still caps how many run at once.
	FreshContextPerRequest bool
	// Crypto is the randomness behind crypto.getRandomValues and
	// crypto.randomUUID, and, when it implements [DigestCrypto], the
	// hashing behind crypto.subtle.digest. Defaults to crypto/rand and
	// [StdDigest].
	Crypto Crypto
	// Clock is the wall-clock time behind Date.now(), new Date(), Date(),
	// performance.now() and performance.timeOrigin. Nil leaves them on the
	// system clock at native speed. See [Clock].
	Clock Clock
	// Collator is the string ordering behind Intl.Collator and
	// localeCompare. Nil leaves Intl.Collator undefined. [WithCollator] sets
	// it too. See [Collator].
	Collator Collator
	// Extensions add Go host methods and JS preludes to every engine. See
	// [Extension].
	Extensions []Extension
}

// Runtime renders pages with a pool of quickjs-ng engines. It is safe for
// concurrent use.
type Runtime struct {
	code   []byte
	log    *slog.Logger
	limits Limits
	fresh  bool
	reset  string // the global recycle calls; tests swap it
	crypto Crypto
	clock  Clock // nil means the system clock
	coll   Collator
	ext    extensionSet

	idle chan *worker
	slot chan struct{} // one token per engine that may still be created

	mu     sync.Mutex
	closed bool
}

var _ gosolid.Runtime = (*Runtime)(nil)

// Factory returns a [gosolid.RuntimeFactory] that builds a Runtime from cfg
// and the bundle the App hands it, for [gosolid.WithRuntimeFactory]:
//
//	gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))
//
// The factory ignores cfg.Bundle and cfg.Bytecode, since the App supplies
// the bundle: the build's ssr.js, or the dev server's in dev mode. When
// cfg.Logger is nil, JS console output goes to the App's logger.
func Factory(cfg Config, opts ...Option) gosolid.RuntimeFactory {
	cfg = cfg.with(opts)
	return func(rc gosolid.RuntimeConfig) (gosolid.Runtime, error) {
		c := cfg
		c.Bundle = rc.Bundle
		c.Bytecode = nil
		if c.Logger == nil {
			c.Logger = rc.Logger
		}
		rt, err := New(c)
		if err != nil {
			return nil, err
		}
		return rt, nil
	}
}

// New returns a Runtime for cfg, as changed by opts. It boots one engine right away, so a
// bundle that fails to load or doesn't define __render fails here.
//
// New compiles cfg.Bundle in a throwaway engine whose memory limit is the
// larger of cfg.Limits.MemoryLimitBytes and the 256 MiB [Compile] uses.
// Render engines keep cfg.Limits.MemoryLimitBytes.
func New(cfg Config, opts ...Option) (*Runtime, error) {
	cfg = cfg.with(opts)
	limits := cfg.Limits.withDefaults()
	code := cfg.Bytecode
	if len(code) == 0 {
		if len(cfg.Bundle) == 0 {
			return nil, errors.New("quickjs: empty SSR bundle")
		}
		var err error
		if code, err = compileBundle(cfg.Bundle, limits.MemoryLimitBytes); err != nil {
			return nil, err
		}
	} else {
		code = slices.Clone(code)
	}
	ext, err := buildExtensions(cfg.Extensions)
	if err != nil {
		return nil, err
	}
	if cfg.PoolSize < 1 {
		cfg.PoolSize = runtime.GOMAXPROCS(0)
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	r := &Runtime{
		code:   code,
		log:    cfg.Logger,
		limits: limits,
		fresh:  cfg.FreshContextPerRequest,
		reset:  "__hostReset",
		crypto: cfg.Crypto,
		clock:  cfg.Clock,
		coll:   cfg.Collator,
		ext:    ext,
		idle:   make(chan *worker, cfg.PoolSize),
		slot:   make(chan struct{}, cfg.PoolSize),
	}
	w, err := r.boot()
	if err != nil {
		return nil, err
	}
	for range cfg.PoolSize - 1 {
		r.slot <- struct{}{}
	}
	if r.fresh {
		// The boot only proved the bundle loads.
		r.discard(w)
	} else {
		r.idle <- w
	}
	return r, nil
}

// Compile turns a server bundle into bytecode for [Config.Bytecode], so
// startup skips parsing. Bytecode only loads in the same quickjs-ng
// version ([EngineVersion]).
//
// The parser needs several times the memory of the bytecode it emits: an
// unminified dev bundle of a large app can take more than the 32 MiB
// default [Limits.MemoryLimitBytes] to compile yet under 10 MiB to load.
// So Compile parses in a throwaway engine allowed 256 MiB, freed before it
// returns. The bundle is the app's own build output, not request input.
func Compile(bundle []byte) ([]byte, error) {
	return compileBundle(bundle, compileMemoryLimitBytes)
}

// compileMemoryLimitBytes is the least memory a bundle compiles with. See
// [Compile].
const compileMemoryLimitBytes = 256 << 20

// newCompiler makes the engine compileBundle parses in. Tests wrap it to
// see the memory limit a bundle compiles under.
var newCompiler = newEngine

// compileBundle compiles bundle in an engine allowed the larger of
// memoryLimit and compileMemoryLimitBytes.
func compileBundle(bundle []byte, memoryLimit uint64) ([]byte, error) {
	e, err := newCompiler(engineConfig{memoryLimit: max(memoryLimit, compileMemoryLimitBytes)})
	if err != nil {
		return nil, err
	}
	defer e.close()
	code, err := e.compile(string(bundle), "ssr.js")
	if err != nil {
		return nil, fmt.Errorf("compile bundle: %w", err)
	}
	return code, nil
}

// PoolSize reports the most engines the pool keeps.
func (r *Runtime) PoolSize() int { return cap(r.slot) }

// Render implements [gosolid.Runtime]. It doesn't lock the goroutine to
// an OS thread: the bridge re-reads the stack top at every entry into C,
// and a goroutine can't change threads during a cgo call. A locked
// goroutine waiting for an engine would hold a thread of its own, so a
// burst of waiters would spawn one thread each.
//
// Render waits at most [Limits.PoolAcquireTimeout] for an engine, then
// returns [ErrPoolBusy]. The render itself, loaders included, gets
// [Limits.RenderTimeout].
//
// Chunks reach out from another goroutine, and Render returns once all of
// them are written. The engine goes back to the pool as soon as the JS is
// done, without waiting for the client. When out supports write deadlines
// (an [http.ResponseWriter], or a writer with a SetWriteDeadline method),
// each write gets RenderTimeout to finish, and Render clears the deadline
// when it is done.
//
// An engine goes back to the pool only after a render that succeeded, a
// clean __hostReset, and a heap under [Limits.HeapRecycleWatermarkBytes].
// The reset counts against RenderTimeout too.
// Any error, including ctx ending or a limit, destroys it, and the pool
// makes a new one on demand.
func (r *Runtime) Render(ctx context.Context, req gosolid.RenderRequest, data gosolid.DataFunc, out io.Writer) error {
	if r.isClosed() {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if data == nil || out == nil {
		return errors.New("quickjs: Render needs a DataFunc and a writer")
	}
	if len(req.Views) == 0 {
		return fmt.Errorf("quickjs: no views to render for %q", req.URL)
	}
	arg, err := json.Marshal([]renderArg{{URL: req.URL, BuildID: req.BuildID, Nonce: req.Nonce, Views: req.Views, Contexts: req.Contexts, Routes: req.Routes, TrailingSlash: req.TrailingSlash}})
	if err != nil {
		return err
	}

	w, err := r.acquire(ctx)
	if err != nil {
		return err
	}
	// Until settled is set, this owns the engine: a panic unwinding out of
	// the render or the reset frees it and returns its pool slot instead
	// of leaking both.
	var (
		stop    func() bool
		fired   = make(chan struct{})
		o       *output
		settled bool
	)
	defer func() {
		if settled {
			return
		}
		if o != nil {
			o.close()
		}
		if stop != nil && !stop() {
			<-fired
		}
		r.discard(w)
	}()
	rctx, cancel := context.WithTimeoutCause(ctx, r.limits.RenderTimeout, ErrRenderTimeout)
	defer cancel()
	// The watchdog stays armed through the reset, so a reset that never
	// returns can't hold the engine past RenderTimeout either.
	stop = context.AfterFunc(rctx, func() {
		w.e.interrupt()
		close(fired)
	})
	o = startOutput(ctx, out, r.limits.RenderTimeout)
	st := newRenderState(rctx, data, o, r.log, r.limits)
	err = w.render(rctx, arg, st)
	reuse := false
	if err == nil {
		reuse, err = r.recycle(w)
	}
	timedOut := !stop()
	if timedOut {
		// The interrupt ran or is running; wait so it can't touch a freed
		// engine.
		<-fired
	}
	settled = true
	if reuse && !timedOut {
		r.release(w)
	} else {
		r.discard(w)
	}
	// The engine is back in the pool; only this goroutine waits for the
	// client to take the rest of the page.
	writeErr := o.finish()
	if err == nil && !timedOut {
		if writeErr != nil {
			return fmt.Errorf("quickjs: write response: %w", writeErr)
		}
		return nil
	}
	switch {
	case st.limitErr != nil:
		return st.limitErr
	case ctx.Err() != nil:
		return ctx.Err()
	case rctx.Err() != nil:
		return context.Cause(rctx)
	}
	return err
}

// recycle readies a pooled engine for the next render and reports whether
// it may be reused. It may not when it is a fresh-per-request engine, when
// the reset fails (the error is returned), or when the heap it keeps is
// over the watermark even after a garbage collection.
func (r *Runtime) recycle(w *worker) (bool, error) {
	if r.fresh {
		return false, nil
	}
	if err := w.e.call(r.reset, []byte("[]")); err != nil {
		return false, fmt.Errorf("quickjs: reset engine: %w", err)
	}
	if w.e.heapSize() <= r.limits.HeapRecycleWatermarkBytes {
		return true, nil
	}
	w.e.collect()
	if used := w.e.heapSize(); used > r.limits.HeapRecycleWatermarkBytes {
		r.log.Debug("quickjs: replacing engine over the heap watermark",
			"heap_bytes", used, "watermark_bytes", r.limits.HeapRecycleWatermarkBytes)
		return false, nil
	}
	return true, nil
}

// renderArg is the request object passed to globalThis.__render.
// contexts[i] is the middleware context of views[i], which the bundle gives
// its router as props.context; the router sends it on to the client.
// routes[i] is the route Go matched for views[i], whose data the bundle
// asks for with __goFetch(i, key). trailingSlash is the App's policy, which
// the bundle's links follow and the router sends on to the client.
type renderArg struct {
	URL           string                `json:"url"`
	BuildID       string                `json:"buildId"`
	Nonce         string                `json:"nonce,omitempty"`
	Views         []gosolid.ViewRequest `json:"views"`
	Contexts      []map[string]any      `json:"contexts,omitempty"`
	Routes        []gosolid.RenderRoute `json:"routes,omitempty"`
	TrailingSlash gosolid.TrailingSlash `json:"trailingSlash,omitempty"`
}

func (r *Runtime) isClosed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

func (r *Runtime) acquire(ctx context.Context) (*worker, error) {
	// Prefer a warm engine over booting a new one.
	select {
	case w := <-r.idle:
		return w, nil
	default:
	}
	wait := time.NewTimer(r.limits.PoolAcquireTimeout)
	defer wait.Stop()
	select {
	case w := <-r.idle:
		return w, nil
	case <-r.slot:
		w, err := r.boot()
		if err != nil {
			r.slot <- struct{}{}
			return nil, err
		}
		return w, nil
	case <-wait.C:
		return nil, ErrPoolBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (r *Runtime) release(w *worker) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		w.e.close()
		r.slot <- struct{}{}
		return
	}
	r.idle <- w
}

func (r *Runtime) discard(w *worker) {
	w.e.close()
	r.slot <- struct{}{}
}

// Close implements [gosolid.Runtime]. It frees idle engines; engines in
// use are freed when their render ends. It is safe to call more than once.
func (r *Runtime) Close() error {
	r.mu.Lock()
	r.closed = true
	r.mu.Unlock()
	for {
		select {
		case w := <-r.idle:
			r.discard(w)
		default:
			return nil
		}
	}
}
