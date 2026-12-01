// Command badtag misuses solidgo struct tags.
package main

import (
	"context"
	"net/http"

	"github.com/lunarhue/solidgo/go/solidgo"
)

type rule struct {
	Session string `json:"session" solidgo:"enum=required|optional"`
}

type ctx struct {
	Viewer *string `json:"viewer" solidgo:"nonnull=session:admin"`
}

func main() {
	app := solidgo.New(nil)
	app.Use("auth", solidgo.NewMiddleware(func(context.Context, *http.Request, rule) (ctx, error) { return ctx{}, nil }))
}
