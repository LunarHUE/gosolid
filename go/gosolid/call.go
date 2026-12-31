package gosolid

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
	ErrUnknownCall       = errors.New("gosolid[GS814]: unknown call")
	ErrUnknownMiddleware = errors.New("gosolid[GS815]: unknown middleware")
	ErrBadInput          = errors.New("gosolid[GS907]: bad input")
)

// FuncKind says how a server function was registered. Codegen writes it as
// the kind of the function's ServerCalls entry.
type FuncKind string

// Server function kinds. [NewFunc] makes a KindLoader unless [WithKind] says
// otherwise.
const (
	// KindLoader is a typed read, whose Go types become TypeScript types.
	KindLoader FuncKind = "loader"
	// KindRawLoader is a read that returns raw JSON, such as a GraphQL
	// executor, typed on the TypeScript side.
	KindRawLoader FuncKind = "raw_loader"
)

// CallInfo describes a registered server function.
type CallInfo struct {
	Name   string
	Kind   FuncKind
	Input  reflect.Type
	Output reflect.Type
}

// MiddlewareInfo describes a registered middleware.
type MiddlewareInfo struct {
	Name string
	Rule reflect.Type
	// Server is the type of the server-only value loaders read with
	// [Middleware.FromContext].
	Server reflect.Type
	// Client is the type of the value the client sees as
	// props.context[name], or nil when the middleware sends none
	// ([NoClient]).
	Client reflect.Type
}

// nameRE accepts names like "auth", "machine.get" and "fleet-summary".
var nameRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$`)

func validName(name string) bool { return nameRE.MatchString(name) }

type callEntry struct {
	info CallInfo
	call func(ctx context.Context, name string, input json.RawMessage, limits Limits) (any, error)
}

type mwEntry struct {
	info MiddlewareInfo
	// key is the context key the middleware's value goes under: the
	// *Middleware itself, so [Middleware.FromContext] finds it.
	key any
	// run decodes the rule, calls the middleware and returns its server
	// value and its client value. A redirect or status error comes back
	// already re-checked.
	run func(ctx context.Context, name string, r *http.Request, rule json.RawMessage, limits Limits) (server, client any, err error)
	// client is false when the middleware's client type is [NoClient], so
	// it adds nothing to the context the client sees.
	client bool
}

// Endpoint is something [App.Handle] can register: a [*Func]. Make one with
// [NewLoader], [NewLoaderNoInput], [NewRawLoader] or [NewFunc]. Other packages
// can't implement it.
type Endpoint interface {
	endpoint() callEntry
}

// Func is a typed server function. A route calls it with
// call("name", {...}): Go decodes the input into In and JSON-encodes Out.
// Codegen turns In and Out into TypeScript types.
type Func[In, Out any] struct {
	kind FuncKind
	fn   func(ctx context.Context, in In) (Out, error)
}

// FuncOption configures a [Func].
type FuncOption func(*funcConfig)

type funcConfig struct {
	kind FuncKind
}

// WithKind sets the kind of a [Func]. It panics if k isn't one of the
// FuncKind constants.
func WithKind(k FuncKind) FuncOption {
	switch k {
	case KindLoader, KindRawLoader:
	default:
		panic(fmt.Sprintf("gosolid[GS710]: WithKind: unknown kind %q", k))
	}
	return func(c *funcConfig) { c.kind = k }
}

// NewFunc returns a server function that calls fn. [NewLoader],
// [NewLoaderNoInput] and [NewRawLoader] are shorthands for it. Its kind is
// [KindLoader] unless opts has a [WithKind]. It panics if fn is nil.
func NewFunc[In, Out any](fn func(ctx context.Context, in In) (Out, error), opts ...FuncOption) *Func[In, Out] {
	if fn == nil {
		panic("gosolid[GS707]: NewFunc: nil function")
	}
	cfg := funcConfig{kind: KindLoader}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	return &Func[In, Out]{kind: cfg.kind, fn: fn}
}

// NewLoader returns a [KindLoader] function, a typed read that calls fn. It
// panics if fn is nil.
func NewLoader[In, Out any](fn func(ctx context.Context, in In) (Out, error), opts ...FuncOption) *Func[In, Out] {
	if fn == nil {
		panic("gosolid[GS707]: NewLoader: nil function")
	}
	return NewFunc(fn, withDefaultKind(KindLoader, opts)...)
}

// NewLoaderNoInput returns a loader that takes no input. Its input type is
// struct{}, so the route passes {} or nothing.
func NewLoaderNoInput[Out any](fn func(ctx context.Context) (Out, error), opts ...FuncOption) *Func[struct{}, Out] {
	if fn == nil {
		panic("gosolid[GS707]: NewLoaderNoInput: nil function")
	}
	return NewLoader(func(ctx context.Context, _ struct{}) (Out, error) { return fn(ctx) }, opts...)
}

// NewRawLoader returns a [KindRawLoader] function, a protocol-level read such
// as a GraphQL executor. fn returns JSON that Go doesn't describe, so its
// output is unknown in TypeScript, where the app types it. The server treats
// it like any other loader. NewRawLoader panics if fn is nil.
func NewRawLoader[In any](fn func(ctx context.Context, in In) (json.RawMessage, error), opts ...FuncOption) *Func[In, json.RawMessage] {
	if fn == nil {
		panic("gosolid[GS707]: NewRawLoader: nil function")
	}
	return NewFunc(fn, withDefaultKind(KindRawLoader, opts)...)
}

// withDefaultKind puts WithKind(k) before opts, so an option in opts wins.
func withDefaultKind(k FuncKind, opts []FuncOption) []FuncOption {
	return append([]FuncOption{WithKind(k)}, opts...)
}

func (f *Func[In, Out]) endpoint() callEntry {
	if f == nil || f.fn == nil {
		panic("gosolid[GS708]: nil Func")
	}
	return callEntry{
		info: CallInfo{
			Kind:   f.kind,
			Input:  reflect.TypeFor[In](),
			Output: reflect.TypeFor[Out](),
		},
		call: func(ctx context.Context, name string, raw json.RawMessage, limits Limits) (any, error) {
			var in In
			if err := decodeInput(raw, &in, limits); err != nil {
				return nil, fmt.Errorf("%w for %q: %w", ErrBadInput, name, err)
			}
			return f.fn(ctx, in)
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

// NoClient is the client type of a middleware that sends the browser
// nothing. Its name stays out of props.context, the /_data context frame
// and the TypeScript types gosolid gen writes.
type NoClient = struct{}

// Middleware is a deterministic Go check (auth, RBAC, tenant) that runs
// before any loader or render, on both SSR and /_data. R is the rule type
// routes declare in meta. S is the value it hands to loaders on the
// server, and C the value the client sees.
//
// The two are separate so server-only state (a session token, a database
// handle, a full user record) never reaches the page by accident: only C
// is serialized into the HTML and the /_data context frame, as
// props.context[name], and only C gets TypeScript types. Use [NoClient] for
// C when the client needs nothing.
//
// The *Middleware is also the context key for S: when the check passes,
// downstream loaders read S with [Middleware.FromContext].
type Middleware[R, S, C any] struct {
	fn func(ctx context.Context, r *http.Request, rule R) (S, C, error)
}

// NewMiddleware returns a middleware that calls fn. fn lets the request
// through by returning (server, client, nil). It stops the request by
// returning an error: one made by [Redirect], [ExternalRedirect] or
// [Status], possibly wrapped, or any other error, which fails the request.
// [ExternalRedirect] also fails it on a client navigation. NewMiddleware
// panics if fn is nil. Register the result with [App.Use].
//
// fn runs on page loads and on /_data. On /_data, r.URL and r.RequestURI
// hold the target page's path and query, not /_data?path=..., so a login
// redirect can build its next parameter the same way for both. To tell them
// apart, read the Sec-Fetch-Dest header: browsers send "document" for a page
// load and "empty" for the router's /_data fetch. It is only a hint. Other
// clients can forge it or leave it out, and browsers omit it on plain HTTP
// outside localhost, so never base an access check on it.
//
// On a page load a stop is answered before the JS runtime runs: 302 for a
// redirect, or the status code with its text, such as "Forbidden", as a
// plain-text body. No layout or error page renders. A stop from any view
// that [App.ResolveViews] added, such as a drawer, denies the whole page. On
// a client navigation the router follows the redirect, or shows the status
// in the view.
func NewMiddleware[R, S, C any](fn func(ctx context.Context, r *http.Request, rule R) (server S, client C, err error)) *Middleware[R, S, C] {
	if fn == nil {
		panic("gosolid[GS707]: NewMiddleware: nil function")
	}
	return &Middleware[R, S, C]{fn: fn}
}

// FromContext returns the server value m produced for this request, if m
// ran and let the request through. The client value isn't in ctx.
func (m *Middleware[R, S, C]) FromContext(ctx context.Context) (S, bool) {
	s, ok := ctx.Value(m).(S)
	return s, ok
}

func (m *Middleware[R, S, C]) interceptor() mwEntry {
	if m == nil || m.fn == nil {
		panic("gosolid[GS708]: nil Middleware")
	}
	client := reflect.TypeFor[C]() != reflect.TypeFor[NoClient]()
	info := MiddlewareInfo{Rule: reflect.TypeFor[R](), Server: reflect.TypeFor[S]()}
	if client {
		info.Client = reflect.TypeFor[C]()
	}
	return mwEntry{
		info:   info,
		key:    m,
		client: client,
		run: func(ctx context.Context, name string, r *http.Request, raw json.RawMessage, limits Limits) (any, any, error) {
			var rule R
			if err := decodeInput(raw, &rule, limits); err != nil {
				return nil, nil, fmt.Errorf("%w: rule for middleware %q: %w", ErrBadInput, name, err)
			}
			s, c, err := m.fn(ctx, r, rule)
			if err != nil {
				return nil, nil, fmt.Errorf("gosolid[GS817]: middleware %q: %w", name, checkControlError(err))
			}
			return s, c, nil
		},
	}
}
