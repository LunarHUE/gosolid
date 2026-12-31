//go:build cgo

package quickjs

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// busyError is the type of ErrPoolBusy.
type busyError struct{}

func (busyError) Error() string { return "quickjs: all engines busy" }

// Busy reports that the pool had no free engine.
func (busyError) Busy() bool { return true }

// Errors Render returns when a render hits one of its [Limits]. Each one
// destroys the engine the render ran on.
var (
	// ErrPoolBusy means every engine stayed in use for
	// [Limits.PoolAcquireTimeout]. It has a Busy() bool method that
	// returns true, so a [gosolid.App] answers 503 Service Unavailable
	// with a Retry-After header.
	ErrPoolBusy error = busyError{}
	// ErrRenderTimeout means the render ran past [Limits.RenderTimeout].
	// It matches context.DeadlineExceeded with errors.Is.
	ErrRenderTimeout = fmt.Errorf("quickjs: render timed out: %w", context.DeadlineExceeded)
	// ErrOutputLimit means the bundle tried to write more than
	// [Limits.MaxOutputBytes].
	ErrOutputLimit = errors.New("quickjs: render output limit exceeded")
	// ErrTimerLimit means the bundle scheduled more than
	// [Limits.MaxTimersPerRender] timers.
	ErrTimerLimit = errors.New("quickjs: render timer limit exceeded")
	// ErrFetchLimit means the bundle called __goFetch more than
	// [Limits.MaxFetchesPerRender] times.
	ErrFetchLimit = errors.New("quickjs: render fetch limit exceeded")
	// ErrHostCallLimit means the bundle called extension host methods
	// more than [Limits.MaxHostCallsPerRender] times.
	ErrHostCallLimit = errors.New("quickjs: render host call limit exceeded")
)

// Limits are the ceilings each engine and each render runs under. A zero
// field takes its value from [DefaultLimits], so there is no way to turn a
// limit off.
type Limits struct {
	// MemoryLimitBytes caps what one engine's QuickJS runtime may
	// allocate. An allocation past it throws an out-of-memory error in JS.
	// It doesn't cap compiling Config.Bundle, which gets at least 256 MiB
	// (see [Compile]), but a larger value raises that too.
	MemoryLimitBytes uint64
	// MaxStackSizeBytes caps the C stack one engine's JS may use. Deeper
	// recursion throws a RangeError instead of overflowing the thread. The
	// 2 MiB default fits a route nested 64 layouts deep.
	//
	// The OS thread's stack sets the real ceiling, and its size depends on
	// the platform: glibc sizes new threads from ulimit -s (8 MiB on most
	// distributions) and falls back to 2 MiB under ulimit -s unlimited;
	// musl gives 128 KiB. On each entry into JS the engine lowers the limit
	// to the room left on the current thread, less a 64 KiB reserve, so a
	// limit past it fails early with a RangeError instead of faulting. To
	// get the full default on musl, link with a bigger thread stack:
	//
	//	go build -ldflags '-extldflags "-Wl,-z,stack-size=8388608"'
	MaxStackSizeBytes uint64
	// RenderTimeout bounds one render, loaders included. Past it, running
	// JS is interrupted and Render returns [ErrRenderTimeout]. It defaults
	// to 5 seconds. This is the deadline loaders get on a cold page load.
	// On /_data they get DataTimeout from [gosolid.Limits] instead, 15
	// seconds by default. For one deadline on both, use context.WithTimeout
	// inside the loader.
	RenderTimeout time.Duration
	// MaxOutputBytes caps the bytes one render may write. The write that
	// would cross it fails and Render returns [ErrOutputLimit].
	MaxOutputBytes int64
	// MaxTimersPerRender caps how many timers (setTimeout, setImmediate)
	// one render may schedule in total. Past it Render returns
	// [ErrTimerLimit].
	MaxTimersPerRender int
	// MaxFetchesPerRender caps how many __goFetch calls one render may
	// make in total, refused ones included. Past it Render returns
	// [ErrFetchLimit].
	MaxFetchesPerRender int
	// MaxHostCallBytes caps the argument and the result of one call to an
	// [Extension] method, in bytes after base64 decoding for raw methods.
	// A call over it throws in JS (or rejects its Promise); the render
	// goes on.
	MaxHostCallBytes int
	// MaxHostCallsPerRender caps how many [Extension] method calls one
	// render may make, sync and async together. Past it Render returns
	// [ErrHostCallLimit]. Calls at module scope, outside a render, don't
	// count.
	MaxHostCallsPerRender int
	// PoolAcquireTimeout bounds how long Render waits for an engine. Past
	// it Render returns [ErrPoolBusy] instead of queuing.
	PoolAcquireTimeout time.Duration
	// HeapRecycleWatermarkBytes is the most heap a pooled engine may keep
	// after a render and its reset. An engine above it, even after a
	// garbage collection, is destroyed instead of going back to the pool.
	HeapRecycleWatermarkBytes uint64
}

// DefaultLimits returns the limits docs/SPEC.md section 8.3 sets.
func DefaultLimits() Limits {
	return Limits{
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
}

// withDefaults fills zero and negative fields from DefaultLimits.
func (l Limits) withDefaults() Limits {
	d := DefaultLimits()
	if l.MemoryLimitBytes == 0 {
		l.MemoryLimitBytes = d.MemoryLimitBytes
	}
	if l.MaxStackSizeBytes == 0 {
		l.MaxStackSizeBytes = d.MaxStackSizeBytes
	}
	if l.RenderTimeout <= 0 {
		l.RenderTimeout = d.RenderTimeout
	}
	if l.MaxOutputBytes <= 0 {
		l.MaxOutputBytes = d.MaxOutputBytes
	}
	if l.MaxTimersPerRender <= 0 {
		l.MaxTimersPerRender = d.MaxTimersPerRender
	}
	if l.MaxFetchesPerRender <= 0 {
		l.MaxFetchesPerRender = d.MaxFetchesPerRender
	}
	if l.MaxHostCallBytes <= 0 {
		l.MaxHostCallBytes = d.MaxHostCallBytes
	}
	if l.MaxHostCallsPerRender <= 0 {
		l.MaxHostCallsPerRender = d.MaxHostCallsPerRender
	}
	if l.PoolAcquireTimeout <= 0 {
		l.PoolAcquireTimeout = d.PoolAcquireTimeout
	}
	if l.HeapRecycleWatermarkBytes == 0 {
		l.HeapRecycleWatermarkBytes = d.HeapRecycleWatermarkBytes
	}
	return l
}
