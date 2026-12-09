package webui

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// register adds the app's capabilities. gosolid gen reads these calls and
// writes their types to .gosolid/capabilities.gen.d.ts, so cap("site.info", {}) in
// a route knows what it returns.
func register(app *gosolid.App, backend Backend) {
	app.Handle("site.info", gosolid.NewLoaderNoInput(func(ctx context.Context) (Site, error) {
		return backend.Site(ctx)
	}))
}
