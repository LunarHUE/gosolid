// Package wire registers loaders whose types have a JSON encoding that
// differs from their Go kind.
package wire

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Handle uintptr

type Uintptrs struct {
	Value  uintptr            `json:"value"`
	Ptr    *uintptr           `json:"ptr"`
	List   []uintptr          `json:"list"`
	Named  Handle             `json:"named"`
	Keys   map[uintptr]string `json:"keys"`
	Quoted uintptr            `json:"quoted,string"`
}

// echo returns a loader that sends its input back.
func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func Register(app *gosolid.App) {
	app.Handle("uintptr", echo[uintptr]())
	app.Handle("uintptrs", echo[Uintptrs]())
}
