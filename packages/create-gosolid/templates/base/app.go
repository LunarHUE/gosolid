package main

import (
	"context"
	"runtime"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// SiteInfo is what the home page shows.
type SiteInfo struct {
	Name      string `json:"name"`
	GoVersion string `json:"goVersion"`
}

// register adds the app's server functions. gosolid gen reads these calls and
// writes their types to .gosolid/server.d.ts, so call("site.info", {}) in
// a route knows what it returns.
func register(app *gosolid.App) {
	app.Handle("site.info", gosolid.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "gosolid-app", GoVersion: runtime.Version()}, nil
	}))
}
