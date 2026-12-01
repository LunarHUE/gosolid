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
	ErrUnknownCapability = errors.New("solidgo: unknown capability")
	ErrUnknownMiddleware = errors.New("solidgo: unknown middleware")
	ErrBadInput          = errors.New("solidgo: bad input")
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
	call func(ctx context.Context, input json.RawMessage) (any, error)
}

type mwEntry struct {
	info MiddlewareInfo
	run  func(ctx context.Context, r *http.Request, params map[string]string, rule json.RawMessage) (Outcome, error)
}

// Loader registers a typed read. The route declares it with
// cap("name", {...}); Go decodes the input into In and JSON-encodes Out.
// Codegen reflects In and Out into TypeScript types.
//
// Loader panics if name is invalid or already registered, the same way
// http.ServeMux.Handle does.
func Loader[In, Out any](app *App, name string, fn func(ctx context.Context, in In) (Out, error)) {
	registerCap(app, name, KindLoader, fn)
}

// Capability registers a protocol-level capability, such as a GraphQL
// executor, whose output is typed on the TypeScript side. It behaves like
// [Loader] on the server.
func Capability[In any](app *App, name string, fn func(ctx context.Context, in In) (json.RawMessage, error)) {
	registerCap(app, name, KindCapability, fn)
}

func registerCap[In, Out any](app *App, name string, kind Kind, fn func(context.Context, In) (Out, error)) {
	if fn == nil {
		panic("solidgo: nil function for capability " + name)
	}
	app.addCap(capEntry{
		info: CapabilityInfo{
			Name:   name,
			Kind:   kind,
			Input:  reflect.TypeFor[In](),
			Output: reflect.TypeFor[Out](),
		},
		call: func(ctx context.Context, raw json.RawMessage) (any, error) {
			var in In
			if err := decodeInput(raw, &in, app.limits); err != nil {
				return nil, fmt.Errorf("%w for %q: %w", ErrBadInput, name, err)
			}
			return fn(ctx, in)
		},
	})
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

// MiddlewareReq is what a middleware sees for one request. R is the rule
// type the route's meta declares, e.g. {session: "required"}.
type MiddlewareReq[R any] struct {
	HTTP   *http.Request
	Params map[string]string
	Rule   R
}

// DecisionKind is the outcome of a middleware.
type DecisionKind int

// Decision kinds. The zero value is DecisionAllow so an empty Decision lets
// the request through with a zero context.
const (
	DecisionAllow DecisionKind = iota
	DecisionRedirect
	DecisionStatus
)

func (k DecisionKind) String() string {
	switch k {
	case DecisionAllow:
		return "allow"
	case DecisionRedirect:
		return "redirect"
	case DecisionStatus:
		return "status"
	default:
		return fmt.Sprintf("DecisionKind(%d)", int(k))
	}
}

// Decision is a middleware result: let the request through with a typed
// context C, redirect it, or stop it with a status code.
type Decision[C any] struct {
	kind     DecisionKind
	ctx      C
	location string
	status   int
	err      error
}

// Allow lets the request through. c flows to downstream loaders and to the
// route group as props.context.<name>.
func Allow[C any](c C) Decision[C] {
	return Decision[C]{kind: DecisionAllow, ctx: c}
}

// Redirect sends the client to location with 302 Found (or a redirect
// control frame on /_data). location must be a same-origin path such as
// "/login?next=/x". A target that could leave the origin ("//evil.com",
// "/\evil.com", "https://...", "javascript:...") or that holds a control
// character makes the decision invalid: [App.RunMiddleware] returns an error
// wrapping [ErrBadRedirect] instead of redirecting. Use [ExternalRedirect]
// for intentional off-origin redirects.
func Redirect[C any](location string) Decision[C] {
	return Decision[C]{kind: DecisionRedirect, location: location, status: http.StatusFound, err: validateRedirect(location)}
}

// ExternalRedirect sends the client to another origin, such as an OAuth
// identity provider, with 302 Found. rawURL must be an absolute http or
// https URL with a host, no userinfo and no control characters; anything
// else makes the decision invalid, as with [Redirect].
func ExternalRedirect[C any](rawURL string) Decision[C] {
	return Decision[C]{kind: DecisionRedirect, location: rawURL, status: http.StatusFound, err: validateExternalRedirect(rawURL)}
}

// Status stops the request with the given HTTP status code.
func Status[C any](code int) Decision[C] {
	return Decision[C]{kind: DecisionStatus, status: code}
}

// Kind reports which constructor made d.
func (d Decision[C]) Kind() DecisionKind { return d.kind }

// Context returns the value passed to Allow.
func (d Decision[C]) Context() C { return d.ctx }

// Location returns the redirect target.
func (d Decision[C]) Location() string { return d.location }

// Err reports why a redirect target was rejected, or nil.
func (d Decision[C]) Err() error { return d.err }

// StatusCode returns the HTTP status for a redirect or status decision.
func (d Decision[C]) StatusCode() int { return d.status }

func (d Decision[C]) outcome() (Outcome, error) {
	o := Outcome{Kind: d.kind, Location: d.location, Status: d.status}
	switch d.kind {
	case DecisionAllow:
		o.Context = d.ctx
	case DecisionRedirect:
		if d.location == "" {
			return Outcome{}, errors.New("redirect with empty location")
		}
		if d.err != nil {
			return Outcome{}, d.err
		}
	case DecisionStatus:
		if d.status < 400 || d.status > 599 {
			return Outcome{}, fmt.Errorf("status decision needs a 4xx or 5xx code, got %d", d.status)
		}
	default:
		return Outcome{}, fmt.Errorf("unknown decision kind %d", int(d.kind))
	}
	return o, nil
}

// Outcome is a [Decision] with its context type erased, as returned by
// [App.RunMiddleware].
type Outcome struct {
	Kind     DecisionKind
	Context  any
	Location string
	Status   int
}

// Middleware registers a deterministic Go check (auth, RBAC, tenant) that
// runs before any loader or render, on both SSR and /_data. R is the rule
// type routes declare in meta; C is the context it produces.
//
// Middleware panics if name is invalid or already registered.
func Middleware[R, C any](app *App, name string, fn func(ctx context.Context, req MiddlewareReq[R]) (Decision[C], error)) {
	if fn == nil {
		panic("solidgo: nil function for middleware " + name)
	}
	app.addMiddleware(mwEntry{
		info: MiddlewareInfo{
			Name:    name,
			Rule:    reflect.TypeFor[R](),
			Context: reflect.TypeFor[C](),
		},
		run: func(ctx context.Context, r *http.Request, params map[string]string, raw json.RawMessage) (Outcome, error) {
			var rule R
			if err := decodeInput(raw, &rule, app.limits); err != nil {
				return Outcome{}, fmt.Errorf("%w: rule for middleware %q: %w", ErrBadInput, name, err)
			}
			d, err := fn(ctx, MiddlewareReq[R]{HTTP: r, Params: params, Rule: rule})
			if err != nil {
				return Outcome{}, err
			}
			o, err := d.outcome()
			if err != nil {
				return Outcome{}, fmt.Errorf("solidgo: middleware %q: %w", name, err)
			}
			return o, nil
		},
	})
}
