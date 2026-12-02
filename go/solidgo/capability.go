package solidgo

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"regexp"
)

// Errors returned by [App.Call] and [App.RunMiddleware]. Test with errors.Is.
var (
	ErrUnknownCapability = errors.New("solidgo[SG814]: unknown capability")
	ErrUnknownMiddleware = errors.New("solidgo[SG815]: unknown middleware")
	ErrBadInput          = errors.New("solidgo[SG907]: bad input")
)

// Kind says how a capability was registered. Codegen uses it to pick the
// TypeScript helper (cap() for loaders, a client adapter for capabilities).
type Kind string

// Capability kinds.
const (
	KindLoader     Kind = "loader"
	KindCapability Kind = "capability"
)

// CapabilityInfo describes a registered loader or capability.
type CapabilityInfo struct {
	Name   string
	Kind   Kind
	Input  reflect.Type
	Output reflect.Type
}

// MiddlewareInfo describes a registered middleware.
type MiddlewareInfo struct {
	Name    string
	Rule    reflect.Type
	Context reflect.Type
}

// nameRE accepts names like "auth", "machine.get" and "fleet-summary".
var nameRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$`)

func validName(name string) bool { return nameRE.MatchString(name) }

type capEntry struct {
	info CapabilityInfo
	call func(ctx context.Context, name string, input json.RawMessage, limits Limits) (any, error)
}

type mwEntry struct {
	info MiddlewareInfo
	// key is the context key the middleware's value goes under: the
	// *Middleware itself, so [Middleware.FromContext] finds it.
	key any
	// run decodes the rule, calls the middleware and returns its context
	// value. A redirect or status error comes back already re-checked.
	run func(ctx context.Context, name string, r *http.Request, rule json.RawMessage, limits Limits) (any, error)
}

// Endpoint is something [App.Handle] can register: a [*Loader] or a
// [*Capability]. Make one with [NewLoader], [NewLoaderNoInput] or
// [NewCapability]. Other packages can't implement it.
type Endpoint interface {
	endpoint() capEntry
}

// Loader is a typed read. The route declares it with cap("name", {...});
// Go decodes the input into In and JSON-encodes Out. Codegen reflects In
// and Out into TypeScript types.
type Loader[In, Out any] struct {
	fn func(ctx context.Context, in In) (Out, error)
}

// NewLoader returns a loader that calls fn. It panics if fn is nil.
func NewLoader[In, Out any](fn func(ctx context.Context, in In) (Out, error)) *Loader[In, Out] {
	if fn == nil {
		panic("solidgo[SG707]: NewLoader: nil function")
	}
	return &Loader[In, Out]{fn: fn}
}

// NewLoaderNoInput returns a loader that takes no input. Its input type is
// struct{}, so the route passes {} or nothing.
func NewLoaderNoInput[Out any](fn func(ctx context.Context) (Out, error)) *Loader[struct{}, Out] {
	if fn == nil {
		panic("solidgo[SG707]: NewLoaderNoInput: nil function")
	}
	return &Loader[struct{}, Out]{fn: func(ctx context.Context, _ struct{}) (Out, error) { return fn(ctx) }}
}

func (l *Loader[In, Out]) endpoint() capEntry {
	if l == nil || l.fn == nil {
		panic("solidgo[SG708]: nil Loader")
	}
	return newCapEntry(KindLoader, l.fn)
}

// Capability is a protocol-level endpoint, such as a GraphQL executor,
// whose output is typed on the TypeScript side. The server treats it like a
// [Loader].
type Capability[In any] struct {
	fn func(ctx context.Context, in In) (json.RawMessage, error)
}

// NewCapability returns a capability that calls fn. It panics if fn is nil.
func NewCapability[In any](fn func(ctx context.Context, in In) (json.RawMessage, error)) *Capability[In] {
	if fn == nil {
		panic("solidgo[SG707]: NewCapability: nil function")
	}
	return &Capability[In]{fn: fn}
}

func (c *Capability[In]) endpoint() capEntry {
	if c == nil || c.fn == nil {
		panic("solidgo[SG708]: nil Capability")
	}
	return newCapEntry(KindCapability, c.fn)
}

func newCapEntry[In, Out any](kind Kind, fn func(context.Context, In) (Out, error)) capEntry {
	return capEntry{
		info: CapabilityInfo{
			Kind:   kind,
			Input:  reflect.TypeFor[In](),
			Output: reflect.TypeFor[Out](),
		},
		call: func(ctx context.Context, name string, raw json.RawMessage, limits Limits) (any, error) {
			var in In
			if err := decodeInput(raw, &in, limits); err != nil {
				return nil, fmt.Errorf("%w for %q: %w", ErrBadInput, name, err)
			}
			return fn(ctx, in)
		},
	}
}

// decodeStrict decodes raw into v and rejects unknown fields and trailing
// data. Empty input leaves v at its zero value.
func decodeStrict(raw json.RawMessage, v any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("trailing data after JSON value")
	}
	return nil
}

// Interceptor is something [App.Use] can register: a [*Middleware] made
// with [NewMiddleware]. Other packages can't implement it.
type Interceptor interface {
	interceptor() mwEntry
}

// Middleware is a deterministic Go check (auth, RBAC, tenant) that runs
// before any loader or render, on both SSR and /_data. R is the rule type
// routes declare in meta; C is the context it produces.
//
// The *Middleware is also the context key for C: when the check passes,
// downstream loaders read C with [Middleware.FromContext].
type Middleware[R, C any] struct {
	fn func(ctx context.Context, r *http.Request, rule R) (C, error)
}

// NewMiddleware returns a middleware that calls fn. fn lets the request
// through by returning (c, nil). It stops the request by returning an
// error: one made by [Redirect], [ExternalRedirect] or [Status], possibly
// wrapped, or any other error, which fails the request. NewMiddleware
// panics if fn is nil.
func NewMiddleware[R, C any](fn func(ctx context.Context, r *http.Request, rule R) (C, error)) *Middleware[R, C] {
	if fn == nil {
		panic("solidgo[SG707]: NewMiddleware: nil function")
	}
	return &Middleware[R, C]{fn: fn}
}

// FromContext returns the context value m produced for this request, if m
// ran and let the request through.
func (m *Middleware[R, C]) FromContext(ctx context.Context) (C, bool) {
	c, ok := ctx.Value(m).(C)
	return c, ok
}

func (m *Middleware[R, C]) interceptor() mwEntry {
	if m == nil || m.fn == nil {
		panic("solidgo[SG708]: nil Middleware")
	}
	return mwEntry{
		info: MiddlewareInfo{
			Rule:    reflect.TypeFor[R](),
			Context: reflect.TypeFor[C](),
		},
		key: m,
		run: func(ctx context.Context, name string, r *http.Request, raw json.RawMessage, limits Limits) (any, error) {
			var rule R
			if err := decodeInput(raw, &rule, limits); err != nil {
				return nil, fmt.Errorf("%w: rule for middleware %q: %w", ErrBadInput, name, err)
			}
			c, err := m.fn(ctx, r, rule)
			if err != nil {
				return nil, fmt.Errorf("solidgo[SG817]: middleware %q: %w", name, checkControlError(err))
			}
			return c, nil
		},
	}
}
