// Command badtag misuses gosolid struct tags.
package main

import (
	"context"
	"net/http"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type rule struct {
	Session string `json:"session" gosolid:"enum=required|optional"`
}

type ctx struct {
	Viewer *string `json:"viewer" gosolid:"nonnull=session:admin"`
}

func main() {
	app, _ := gosolid.New()
	app.Use("auth", gosolid.NewMiddleware(func(context.Context, *http.Request, rule) (ctx, ctx, error) { return ctx{}, ctx{}, nil }))
}
