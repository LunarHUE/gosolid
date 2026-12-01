// Package solidgo is the server SDK for SolidGo apps.
//
// Go owns HTTP, routing, auth and data. A [Runtime] (QuickJS by default, see
// the engine/quickjs package) only turns a route plus its data into HTML.
// Apps register typed loaders and capabilities with [App.Handle] and
// middlewares with [App.Use], then mount the [App] itself on any net/http
// server, since *App is an [http.Handler].
//
// The package has no cgo and no dependencies outside the standard library.
package solidgo

import (
	"context"
	"encoding/json"
	"io"
)

// Runtime renders a route to HTML. Implementations must be safe for
// concurrent use; Render may be called from many goroutines at once.
type Runtime interface {
	// Render writes the HTML for req to out, streaming as data settles.
	// The runtime calls loader for each data descriptor the page reads.
	// Render must return promptly once ctx is done.
	Render(ctx context.Context, req RenderRequest, loader LoaderFunc, out io.Writer) error
	// Close releases engine resources. Render after Close returns an error.
	Close() error
}

// LoaderFunc runs the capability called name with a JSON-encoded input and
// returns a JSON-encodable result. [App.Call] is the LoaderFunc an App hands
// to its Runtime.
type LoaderFunc func(ctx context.Context, name string, input json.RawMessage) (any, error)

// RenderRequest is everything a Runtime needs to render one response.
type RenderRequest struct {
	// URL is the request path plus query, e.g. "/machines/m1?tab=logs".
	URL string
	// BuildID identifies the deployed client bundle.
	BuildID string
	// Views lists the router views to render. A plain page load has one
	// view named "page".
	Views []ViewRequest
	// Contexts holds one map per entry in Views, in the same order: the
	// values the view's middlewares returned, keyed by middleware name.
	// The runtime hands each map to its view as props.context, so
	// Contexts[i]["auth"] is props.context.auth. It is nil when the app
	// has no routes.json.
	Contexts []map[string]any
}

// ViewRequest names one router view and the path it shows. Apps that layer
// several views (a page plus a peek drawer, say) return more than one from
// the function given to [App.ResolveViews].
type ViewRequest struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

// DefaultView is the view name used when no resolver is set.
const DefaultView = "page"
