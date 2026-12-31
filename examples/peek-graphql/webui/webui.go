// Package webui is the GoSolid side of the example, shared by every way
// of running it: the views a request opens, and the graphql server function
// the routes load their data through. It knows the fleet only as a
// [backend.Backend], so main can hand it an in-process one or a remote
// one.
//
// gosolid gen reads this package: gosolid gen --pkg ./webui.
package webui

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"

	"github.com/lunarhue/gosolid/examples/peek-graphql/backend"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// MaxPeeks is how many peeks a URL may stack with ?p=. src/peek.ts has
// the same limit.
const MaxPeeks = 3

// GraphQLInput is what call("graphql", ...) sends: the document under
// "query", and each variable under its own name. Variables are strings,
// so param("id") and search("q") can fill them in a route's data.
type GraphQLInput map[string]string

// New returns the app with the example's views and server functions
// registered on it. opts are passed to [gosolid.New].
func New(b backend.Backend, opts ...gosolid.Option) (*gosolid.App, error) {
	app, err := gosolid.New(opts...)
	if err != nil {
		return nil, err
	}
	register(app, b)
	return app, nil
}

func register(app *gosolid.App, b backend.Backend) {
	// meta.peek is the drawer's width and title. Only the client reads it.
	app.AllowClientMeta("peek")
	app.ResolveViews(Views)
	app.Handle("graphql", gosolid.NewRawLoader(func(ctx context.Context, in GraphQLInput) (json.RawMessage, error) {
		query := in["query"]
		if query == "" {
			return nil, errors.New("graphql: no query")
		}
		vars := make(map[string]any, len(in)-1)
		for k, v := range in {
			if k != "query" {
				vars[k] = v
			}
		}
		return b.Query(ctx, backend.Request{Query: query, Variables: vars})
	}))
}

// Views splits a request into the background page, at the request's own
// path, and one view per ?p= value: peek-0, peek-1 and so on. A cold load
// of /?p=/machines/m1 renders the home page and the machine's peek, and
// GoSolid runs both views' data side by side.
//
// A ?p= value that isn't a safe same-origin path stops the stack there:
// it and every peek after it are dropped, as src/peek.ts drops them.
func Views(r *http.Request) []gosolid.ViewRequest {
	views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.EscapedPath()}}
	for i, raw := range r.URL.Query()["p"] {
		if i == MaxPeeks {
			break
		}
		path, search, ok := peekPath(raw)
		if !ok {
			break
		}
		views = append(views, gosolid.ViewRequest{Name: fmt.Sprintf("peek-%d", i), Path: path, Search: &search})
	}
	return views
}

// peekPath turns a ?p= value, such as "/machines/m1?tab=x", into the
// escaped path and independent query of its view.
func peekPath(raw string) (string, string, bool) {
	if len(raw) == 0 || raw[0] != '/' {
		return "", "", false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "" || u.Host != "" || u.Opaque != "" {
		return "", "", false
	}
	clean, err := gosolid.ValidatePath(u.EscapedPath())
	if err != nil {
		return "", "", false
	}
	return clean, u.RawQuery, true
}
