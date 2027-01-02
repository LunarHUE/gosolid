// Package gosolid is the server SDK for GoSolid apps.
//
// Go owns HTTP, routing, auth and data. A [Runtime] (QuickJS by default, see
// the engine/quickjs package) only turns a route plus its data into HTML.
// Apps register typed server functions with [App.Handle] and
// middlewares with [App.Use], then mount the [App] itself on any net/http
// server, since *App is an [http.Handler].
//
// The package has no cgo and no dependencies outside the standard library.
package gosolid

import (
	"context"
	"encoding/json"
	"io"
)

// Runtime renders a route to HTML. Implementations must be safe for
// concurrent use; Render may be called from many goroutines at once.
type Runtime interface {
	// Render writes the HTML for req to out, streaming as data settles.
	// The runtime calls data for each data key a view's route reads.
	// Render must return promptly once ctx is done.
	Render(ctx context.Context, req RenderRequest, data DataFunc, out io.Writer) error
	// Close releases engine resources. Render after Close returns an error.
	Close() error
}

// LoaderFunc runs the server function called name with a JSON-encoded input and
// returns a JSON-encodable result. [App.Call] is the LoaderFunc an App hands
// to its Runtime.
type LoaderFunc func(ctx context.Context, name string, input json.RawMessage) (any, error)

// DataFunc loads the data that the route of req.Views[view] declares under
// key, such as "summary" or "$layout[0].user", and returns a JSON-encodable
// result. The runtime names only the view and the key. Go picks the
// server function and binds its input from its own routes.json, and runs it
// under that view's middleware context, so nothing JS sends can change
// which server function runs or what it gets. A key the route doesn't declare
// fails with an error wrapping [ErrUndeclaredCall].
type DataFunc func(ctx context.Context, view int, key string) (any, error)

// RenderRequest is everything a Runtime needs to render one response.
type RenderRequest struct {
	// URL is the request path plus query, e.g. "/machines/m1?tab=logs".
	URL string
	// BuildID identifies the deployed client bundle.
	BuildID string
	// Nonce is the optional CSP nonce for scripts in this response.
	Nonce string
	// Views lists the router views to render. A plain page load has one
	// view named "page".
	Views []ViewRequest
	// Contexts holds one map per entry in Views, in the same order: the
	// client values the view's middlewares returned, keyed by middleware
	// name. Middlewares whose client type is [NoClient] aren't in it.
	// The runtime hands each map to its view as props.context, so
	// Contexts[i]["auth"] is props.context.auth. It is nil when the app
	// has no routes.json.
	Contexts []map[string]any
	// Routes holds one entry per entry in Views, in the same order: the
	// route Go matched for the view's path, or the not-found route. The
	// runtime renders that route and loads its data with [DataFunc], so it
	// never matches paths or binds inputs itself. It is nil when the app
	// has no routes.json.
	Routes []RenderRoute
	// TrailingSlash is the App's policy, which the runtime passes to the
	// bundle so the links it renders and the client follow it. "" means
	// [TrailingSlashRedirect].
	TrailingSlash TrailingSlash
}

// RenderRoute is the route Go matched for one view.
type RenderRoute struct {
	// ID is the route's ID, or "" when no route matched and the manifest
	// has no not-found route.
	ID string `json:"id"`
	// Params holds the matched path params, unescaped. It is never nil.
	Params map[string]string `json:"params"`
	// ClientMetaOnly is true when the route has meta and every key of it is
	// one only the client reads, declared with [App.AllowClientMeta], so no
	// middleware runs for the view. The not-found page that shows when the
	// route's data finds nothing has none either. False says nothing:
	// middleware may run.
	ClientMetaOnly bool `json:"clientMetaOnly,omitempty"`
}

// ViewRequest names one router view and the path it shows. Apps that layer
// several views (a page plus a peek drawer, say) return more than one from
// the function given to [App.ResolveViews].
type ViewRequest struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Search is the view's query string, with or without a leading ?.
	// Set it to &u.RawQuery even when empty to keep a view independent.
	// A nil Search inherits the request query only on the request path.
	Search *string `json:"search,omitempty"`
}

// DefaultView is the view name used when no resolver is set.
const DefaultView = "page"
