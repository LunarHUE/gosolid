package webui

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// register adds the app's server functions. gosolid gen reads these calls and
// writes their types to .gosolid/server.d.ts, so call("site.info", {}) in
// a route knows what it returns.
func register(app *gosolid.App, backend Backend) {
	app.Handle("site.info", gosolid.NewLoaderNoInput(func(ctx context.Context) (Site, error) {
		return backend.Site(ctx)
	}))
}
