// Package inputkey reads a map whose key type can only be sent.
package inputkey

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Key struct{ N int }

func (Key) MarshalText() ([]byte, error) { return []byte("k"), nil }

func Register(app *gosolid.App) {
	app.Handle("x", gosolid.NewLoader(func(context.Context, map[Key]int) (string, error) { return "", nil }))
}
