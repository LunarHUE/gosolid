// Package selfpointer registers a loader of a pointer type codegen rejects.
package selfpointer

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type P *P

func Register(app *gosolid.App) {
	app.Handle("x", gosolid.NewLoaderNoInput(func(context.Context) (P, error) { return nil, nil }))
}
