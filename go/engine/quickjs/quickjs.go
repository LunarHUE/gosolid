// Package quickjs is the default [solidgo.Runtime]: it renders the Solid
// server bundle (dist/ssr.js) inside pooled quickjs-ng engines.
//
// [Runtime] has its final shape (constructor, options, Close semantics,
// context handling), but Render returns [ErrNotImplemented] until the event
// loop that drives renderToStream lands. The engine underneath is ready:
// bridge.c wraps quickjs-ng (vendored in the clib package) and engine.go
// calls it. The package needs cgo; package solidgo does not.
package quickjs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"runtime"
	"sync/atomic"

	"github.com/lunarhue/solidgo/go/engine/quickjs/clib"
	"github.com/lunarhue/solidgo/go/solidgo"
)

// Errors returned by Render.
var (
	ErrNotImplemented = errors.New("quickjs: rendering not implemented yet")
	ErrClosed         = errors.New("quickjs: runtime closed")
)

// EngineVersion is the quickjs-ng version this runtime embeds.
const EngineVersion = clib.Version

// Runtime renders pages with a pool of quickjs-ng engines. It is safe for
// concurrent use.
type Runtime struct {
	bundle   []byte
	poolSize int
	closed   atomic.Bool
}

var _ solidgo.Runtime = (*Runtime)(nil)

// Option configures a [Runtime].
type Option func(*Runtime)

// WithPoolSize sets how many engines the pool keeps. The default is
// GOMAXPROCS. Values below 1 are ignored.
func WithPoolSize(n int) Option {
	return func(r *Runtime) {
		if n >= 1 {
			r.poolSize = n
		}
	}
}

// New returns a Runtime for the given server bundle. The bundle is copied.
func New(ssrBundle []byte, opts ...Option) (*Runtime, error) {
	if len(ssrBundle) == 0 {
		return nil, errors.New("quickjs: empty SSR bundle")
	}
	r := &Runtime{
		bundle:   append([]byte(nil), ssrBundle...),
		poolSize: runtime.GOMAXPROCS(0),
	}
	for _, opt := range opts {
		opt(r)
	}
	return r, nil
}

// PoolSize reports the configured number of engines.
func (r *Runtime) PoolSize() int { return r.poolSize }

// Render implements [solidgo.Runtime].
func (r *Runtime) Render(ctx context.Context, req solidgo.RenderRequest, loader solidgo.LoaderFunc, out io.Writer) error {
	if r.closed.Load() {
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
	return ErrNotImplemented
}

// Close implements [solidgo.Runtime]. It is safe to call more than once.
func (r *Runtime) Close() error {
	r.closed.Store(true)
	return nil
}
