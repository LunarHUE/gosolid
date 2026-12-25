// Package cyclemore registers the types of cycle with one more loader.
package cyclemore

import (
	"context"

	"github.com/lunarhue/gosolid/go/codegen/testdata/analyze/owners/nodes"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func load[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

func Register(app *gosolid.App) {
	app.Handle("a", load[nodes.Node[nodes.Fb]]())
	app.Handle("b", load[nodes.Node[nodes.Fa]]())
	app.Handle("c", load[nodes.Node[nodes.Fb]]())
}
