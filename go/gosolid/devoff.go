//go:build !gosolid_dev

package gosolid

import (
	"context"
	"errors"
	"net/http"
)

// errNoDevBuild is what [New] returns when a binary built without
// -tags gosolid_dev gets a dev proxy URL.
var errNoDevBuild = errors.New("gosolid[GS818]: WithDevProxy: this binary was built without dev mode; rebuild with -tags gosolid_dev, or unset the dev server URL")

// WithDevProxy turns on dev mode against a Vite dev server such as
// "http://127.0.0.1:5173", in binaries built with -tags gosolid_dev.
//
// This binary was built without that tag, so it has no dev proxy, no
// routes.json or ssr.js fetcher and no /@fs/ forwarder. An empty string
// does nothing, so WithDevProxy(os.Getenv("GOSOLID_DEV")) still compiles
// and runs in production. Any other value makes [New] fail with an error
// that says to rebuild with -tags gosolid_dev.
func WithDevProxy(rawURL string) Option {
	return func(a *App) {
		if rawURL != "" {
			a.fail(errNoDevBuild)
		}
	}
}

// devServer is empty without the gosolid_dev tag. App.dev stays nil.
type devServer struct{}

func (*devServer) start(*App)                                    {}
func (*devServer) proxies(*http.Request) bool                    { return false }
func (*devServer) serveProxy(http.ResponseWriter, *http.Request) {}
func (*devServer) servePublic(http.ResponseWriter, *http.Request) bool {
	return false
}
func (*devServer) closeRuntimes() error { return nil }

// NotifyDevServerReady tells the Vite dev server that the Go server
// started. Without -tags gosolid_dev there is no dev server, so it does
// nothing and returns nil.
func (*App) NotifyDevServerReady(context.Context) error { return nil }

func (*App) timedDevSync(context.Context, *requestTrace) {}

func (a *App) renderRuntime(context.Context, *requestTrace, []ViewMatch) (Runtime, func(), error) {
	rt, release := a.acquireRuntime()
	return rt, release, nil
}

// writeDevRenderError is never reached without dev mode. It answers a
// plain 500 so no error text leaves the server.
func (*App) writeDevRenderError(w http.ResponseWriter, _ *http.Request, _ string, _ error) {
	http.Error(w, http.StatusText(http.StatusInternalServerError), http.StatusInternalServerError)
}

func (*App) symbolicateError(_ context.Context, err error, _ []string) error { return err }
