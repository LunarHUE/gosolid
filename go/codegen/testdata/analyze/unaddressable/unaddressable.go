// Package unaddressable puts an enum on a field whose MarshalText is only
// declared on the pointer, and sends the struct by value.
package unaddressable

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type level int

func (*level) MarshalText() ([]byte, error) { return []byte("low"), nil }

type Leveled struct {
	Level level `json:"level" gosolid:"enum=low|high"`
}

func Register(app *gosolid.App) {
	app.Handle("x", gosolid.NewLoaderNoInput(func(context.Context) (Leveled, error) { return Leveled{}, nil }))
}
