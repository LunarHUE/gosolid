// Package quickjs is the default [solidgo.Runtime]: it renders the Solid
// server bundle (dist/ssr.js) inside pooled quickjs-ng engines.
//
// Each engine runs prelude.js, then the bundle, which must define
// globalThis.__render(request). Render calls it and runs an event loop
// until the bundle calls __hostDone: it settles __goFetch promises as Go
// loaders finish, fires timers, and streams every __hostWrite chunk to the
// response, flushing after each one.
//
// The package needs cgo; package solidgo does not.
package quickjs

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"runtime"
	"slices"
	"sync"

	"github.com/lunarhue/solidgo/go/engine/quickjs/clib"
	"github.com/lunarhue/solidgo/go/solidgo"
)

//go:embed prelude.js
var prelude string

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
	// AllowedCapabilities, when non-nil, lists the only capability names
	// __goFetch may call during any render. [WithAllowedCapabilities]
	// narrows it further per request.
	AllowedCapabilities []string
	// Logger receives console output from JS and loader errors that the
	// page sees only as a safe code. Defaults to slog.Default().
	Logger *slog.Logger
}

// Runtime renders pages with a pool of quickjs-ng engines. It is safe for
// concurrent use.
type Runtime struct {
	code    []byte
	allowed map[string]bool // nil: any name
	log     *slog.Logger

	idle chan *worker
	slot chan struct{} // one token per engine that may still be created

	mu     sync.Mutex
	closed bool
}

var _ solidgo.Runtime = (*Runtime)(nil)

// New returns a Runtime for cfg. It boots one engine right away, so a
// bundle that fails to load or doesn't define __render fails here.
func New(cfg Config) (*Runtime, error) {
	code := cfg.Bytecode
	if len(code) == 0 {
		if len(cfg.Bundle) == 0 {
			return nil, errors.New("quickjs: empty SSR bundle")
		}
		var err error
		if code, err = Compile(cfg.Bundle); err != nil {
			return nil, err
		}
	} else {
		code = slices.Clone(code)
	}
	if cfg.PoolSize < 1 {
		cfg.PoolSize = runtime.GOMAXPROCS(0)
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	r := &Runtime{
		code: code,
		log:  cfg.Logger,
		idle: make(chan *worker, cfg.PoolSize),
		slot: make(chan struct{}, cfg.PoolSize),
	}
	if cfg.AllowedCapabilities != nil {
		r.allowed = make(map[string]bool, len(cfg.AllowedCapabilities))
		for _, name := range cfg.AllowedCapabilities {
			r.allowed[name] = true
		}
	}
	w, err := r.boot()
	if err != nil {
		return nil, err
	}
	r.idle <- w
	for range cfg.PoolSize - 1 {
		r.slot <- struct{}{}
	}
	return r, nil
}

// Compile turns a server bundle into bytecode for [Config.Bytecode], so
// startup skips parsing. Bytecode only loads in the same quickjs-ng
// version ([EngineVersion]).
func Compile(bundle []byte) ([]byte, error) {
	e, err := newEngine(engineConfig{})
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

type allowKey struct{}

// WithAllowedCapabilities returns a context under which Render lets
// __goFetch call only the named capabilities, on top of
// [Config.AllowedCapabilities]. A call to any other name rejects at once
// with the code "forbidden" and never reaches the loader. The caller
// passes the capabilities that the matched routes declare and that their
// middleware authorized.
func WithAllowedCapabilities(ctx context.Context, names ...string) context.Context {
	set := make(map[string]bool, len(names))
	for _, n := range names {
		set[n] = true
	}
	return context.WithValue(ctx, allowKey{}, set)
}

func (r *Runtime) gate(ctx context.Context) func(string) bool {
	scoped, _ := ctx.Value(allowKey{}).(map[string]bool)
	return func(name string) bool {
		if r.allowed != nil && !r.allowed[name] {
			return false
		}
		return scoped == nil || scoped[name]
	}
}

// Render implements [solidgo.Runtime]. The goroutine stays on one OS
// thread for the whole render, since QuickJS checks stack depth against
// the thread's stack.
//
// An engine goes back to the pool only after a render that succeeded and
// a clean __hostReset. Any error, including ctx ending, destroys it, and
// the pool makes a new one on demand.
func (r *Runtime) Render(ctx context.Context, req solidgo.RenderRequest, loader solidgo.LoaderFunc, out io.Writer) error {
	if r.isClosed() {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if loader == nil || out == nil {
		return errors.New("quickjs: Render needs a loader and a writer")
	}
	if len(req.Views) == 0 {
		return fmt.Errorf("quickjs: no views to render for %q", req.URL)
	}
	arg, err := json.Marshal([]renderArg{{URL: req.URL, BuildID: req.BuildID, Views: req.Views}})
	if err != nil {
		return err
	}

	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	w, err := r.acquire(ctx)
	if err != nil {
		return err
	}
	fired := make(chan struct{})
	stop := context.AfterFunc(ctx, func() {
		w.e.interrupt()
		close(fired)
	})
	err = w.render(ctx, arg, newRenderState(ctx, r.gate(ctx), loader, out, r.log))
	if !stop() {
		// The interrupt ran or is running; wait so it can't touch a freed
		// engine.
		<-fired
		if err == nil {
			err = ctx.Err()
		}
	}
	if err == nil {
		err = w.e.call("__hostReset", []byte("[]"))
		if err != nil {
			r.discard(w)
			return fmt.Errorf("quickjs: reset engine: %w", err)
		}
		r.release(w)
		return nil
	}
	r.discard(w)
	if ctxErr := ctx.Err(); ctxErr != nil {
		return ctxErr
	}
	return err
}

// renderArg is the request object passed to globalThis.__render.
type renderArg struct {
	URL     string                `json:"url"`
	BuildID string                `json:"buildId"`
	Views   []solidgo.ViewRequest `json:"views"`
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

// Close implements [solidgo.Runtime]. It frees idle engines; engines in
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
