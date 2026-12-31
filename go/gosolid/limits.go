package gosolid

import "time"

// Limits bounds the work one untrusted request can cause. Every field has a
// non-zero default (see [DefaultLimits]); set them with [WithLimits].
type Limits struct {
	// MaxURLLength caps the request URI (path plus query) in bytes. Longer
	// requests get 414 Request-URI Too Long.
	MaxURLLength int
	// MaxQueryParams caps the number of query parameters. More get 400.
	MaxQueryParams int
	// MaxViewsPerRequest caps the views the resolver may return for one
	// request, so ?p= style parameters can't multiply the render work.
	MaxViewsPerRequest int
	// MaxBodyBytes caps a JSON body or capability input in bytes.
	MaxBodyBytes int64
	// MaxJSONDepth caps how deeply objects and arrays may nest in JSON input.
	MaxJSONDepth int
	// DataTimeout is the deadline for one /_data response. It defaults to
	// 15 seconds and has no effect on a cold page load. Loaders there run
	// under the runtime's render timeout: RenderTimeout in quickjs.Limits,
	// 5 seconds by default. With runtime/ipc that is the worker's
	// (gosolid-ssr -render-timeout), and RenderTimeout in ipc.ClientConfig,
	// 10 seconds by default, applies as well. So with the defaults a
	// 6-second loader succeeds on /_data and fails a cold load. For one
	// deadline on both, use context.WithTimeout inside the loader.
	DataTimeout time.Duration
}

// DefaultLimits returns the limits an [App] uses unless told otherwise.
func DefaultLimits() Limits {
	return Limits{
		MaxURLLength:       8 << 10,
		MaxQueryParams:     64,
		MaxViewsPerRequest: 8,
		MaxBodyBytes:       1 << 20,
		MaxJSONDepth:       32,
		DataTimeout:        15 * time.Second,
	}
}

// withDefaults fills every zero or negative field of l from [DefaultLimits].
func (l Limits) withDefaults() Limits {
	d := DefaultLimits()
	if l.MaxURLLength <= 0 {
		l.MaxURLLength = d.MaxURLLength
	}
	if l.MaxQueryParams <= 0 {
		l.MaxQueryParams = d.MaxQueryParams
	}
	if l.MaxViewsPerRequest <= 0 {
		l.MaxViewsPerRequest = d.MaxViewsPerRequest
	}
	if l.MaxBodyBytes <= 0 {
		l.MaxBodyBytes = d.MaxBodyBytes
	}
	if l.MaxJSONDepth <= 0 {
		l.MaxJSONDepth = d.MaxJSONDepth
	}
	if l.DataTimeout <= 0 {
		l.DataTimeout = d.DataTimeout
	}
	return l
}

// WithLimits sets the app's limits. Zero fields keep their defaults, so
// WithLimits(Limits{MaxViewsPerRequest: 2}) changes only that one limit.
// A limit can be tightened or loosened but not turned off.
func WithLimits(l Limits) Option {
	return func(a *App) { a.limits = l.withDefaults() }
}

// Limits returns the limits the app enforces.
func (a *App) Limits() Limits { return a.limits }
