// Package integrated registers endpoints whose types combine several rules
// of encoding/json at once.
package integrated

import (
	"context"
	"errors"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// Color decodes from text and encodes as a number.
type Color int

func (c *Color) UnmarshalText(b []byte) error {
	if string(b) != "red" {
		return errors.New("unknown color")
	}
	*c = 1
	return nil
}

// Parent and Child contain each other. Only Parent itself differs between
// input and output, so Child differs through its reference alone.
type (
	Parent struct {
		Color Color  `json:"color"`
		Child *Child `json:"child"`
	}
	Child struct {
		Parent *Parent `json:"parent"`
	}
)

// Team and Member contain each other and are the same in every position.
type (
	Team struct {
		Members []Member `json:"members"`
	}
	Member struct {
		Team *Team `json:"team"`
	}
)

// echo returns a loader that sends its input back.
func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func Register(app *gosolid.App) {
	app.Handle("parent", echo[Parent]())
	app.Handle("child", echo[*Child]())
	app.Handle("team", echo[Team]())
	app.Handle("member", echo[Member]())
}
