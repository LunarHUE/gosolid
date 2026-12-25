// Package tagembed registers loaders whose structs embed unexported types
// under a json tag name.
package tagembed

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type inner struct{ A string }

type text string

type Value struct {
	ID    string `json:"id"`
	inner `json:"meta"`
}

type Pointer struct {
	ID     string `json:"id"`
	*inner `json:"meta"`
}

// Scalar's embedded text is unexported and not a struct, so it stays out.
type Scalar struct {
	ID   string `json:"id"`
	text `json:"text"`
}

// Plain's meta is unexported and not embedded, so it stays out.
type Plain struct {
	ID   string `json:"id"`
	meta inner  `json:"meta"`
}

// Samples holds values of each loader's output.
var Samples = map[string][]any{
	"value":   {Value{ID: "m", inner: inner{A: "hello"}}},
	"pointer": {Pointer{ID: "m"}, Pointer{ID: "m", inner: &inner{A: "hello"}}},
	"scalar":  {Scalar{ID: "m", text: "t"}},
	"plain":   {Plain{ID: "m", meta: inner{A: "hidden"}}},
}

func Register(app *gosolid.App) {
	app.Handle("value", gosolid.NewLoader(func(_ context.Context, in Value) (Value, error) { return in, nil }))
	app.Handle("pointer", gosolid.NewLoaderNoInput(func(context.Context) (Pointer, error) { return Pointer{}, nil }))
	app.Handle("scalar", gosolid.NewLoaderNoInput(func(context.Context) (Scalar, error) { return Scalar{}, nil }))
	app.Handle("plain", gosolid.NewLoaderNoInput(func(context.Context) (Plain, error) { return Plain{}, nil }))
}
