// Package webui is the GoSolid web UI: the Vite build embedded in the
// binary and the loaders its pages call. New wires it to a Backend.
package webui

import (
	"context"
	"embed"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// dist holds routes.json, ssr.js and client/ from vite build. A fresh
// checkout has only .gitkeep files here, so the package builds before the
// frontend does.
//
//go:embed all:dist
var dist embed.FS

// Site is what the home page shows.
type Site struct {
	Name      string `json:"name"`
	GoVersion string `json:"goVersion"`
}

// Backend is where the loaders get their data.
type Backend interface {
	Site(ctx context.Context) (Site, error)
}

// New returns the web UI as an http.Handler that renders pages and answers
// /_data and /_client. opts come after the defaults, so they can replace
// the runtime factory or add a dev proxy and a logger.
func New(backend Backend, opts ...gosolid.Option) (*gosolid.App, error) {
	app, err := gosolid.New(append([]gosolid.Option{
		gosolid.WithDist(dist),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
	}, opts...)...)
	if err != nil {
		return nil, err
	}
	register(app, backend)
	return app, nil
}
