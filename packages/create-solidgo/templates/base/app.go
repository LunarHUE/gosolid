package main

import (
	"context"
	"runtime"

	"github.com/lunarhue/solidgo/go/solidgo"
)

// SiteInfo is what the home page shows.
type SiteInfo struct {
	Name      string `json:"name"`
	GoVersion string `json:"goVersion"`
}

// register adds the app's capabilities. solidgo gen reads these calls and
// writes their types to src/capabilities.gen.ts, so cap("site.info", {}) in
// a route knows what it returns.
func register(app *solidgo.App) {
	app.Handle("site.info", solidgo.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "solidgo-app", GoVersion: runtime.Version()}, nil
	}))
}
