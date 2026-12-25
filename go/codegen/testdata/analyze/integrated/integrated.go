// Package integrated registers endpoints whose types combine several rules
// of encoding/json at once.
package integrated

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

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

// Mode checks its own values, so only the enum tag says what they are.
type Mode string

func (m *Mode) UnmarshalJSON(b []byte) error {
	switch string(b) {
	case `"on"`, `"off"`:
		*m = Mode(b[1 : len(b)-1])
		return nil
	}
	return errors.New("unknown mode")
}

type (
	ModeRule struct {
		Mode Mode `json:"mode" gosolid:"enum=on|off"`
	}
	ModeCtx struct {
		User *string `json:"user" gosolid:"nonnull=mode:on"`
	}
)

// Count is an int with its own UnmarshalJSON.
type Count int

func (c *Count) UnmarshalJSON(b []byte) error {
	n, err := strconv.Atoi(string(b))
	*c = Count(n)
	return err
}

type Quoted struct {
	Handle *uintptr     `json:"handle,string"`
	Number *json.Number `json:"number,string"`
	Count  Count        `json:"count,string"`
	Ptr    *Count       `json:"ptr,string"`
}

type inner struct {
	A string `json:"a"`
}

// point has a method that encoding/json can't call on an unexported embed.
type point struct {
	X int `json:"x"`
}

func (p *point) UnmarshalText([]byte) error { return errors.New("not called") }

// Go can encode all of these, but can't decode into a nil *inner.
type (
	Tagged struct {
		ID     string `json:"id"`
		*inner `json:"meta"`
	}
	Promoted struct {
		ID string `json:"id"`
		*inner
	}
	Nested struct {
		List  []Tagged            `json:"list"`
		ByKey map[string]Promoted `json:"byKey"`
	}
	Settable struct {
		inner `json:"meta"`
	}
	Points struct {
		Point struct {
			point `json:"p"`
		} `json:"point"`
	}
	EmbedRule struct {
		Mode   string `json:"mode" gosolid:"enum=on|off"`
		*inner `json:"meta"`
	}
	EmbedCtx struct {
		*inner `json:"meta" gosolid:"nonnull=mode:on"`
	}
)

// NewTagged and NewPromoted set the embedded pointer.
func NewTagged(id, a string) Tagged     { return Tagged{ID: id, inner: &inner{A: a}} }
func NewPromoted(id, a string) Promoted { return Promoted{ID: id, inner: &inner{A: a}} }

// echo returns a loader that sends its input back.
func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func Register(app *gosolid.App) {
	app.Handle("parent", echo[Parent]())
	app.Handle("child", echo[*Child]())
	app.Handle("team", echo[Team]())
	app.Handle("member", echo[Member]())
	app.Handle("mode", echo[ModeRule]())
	app.Handle("quoted", echo[Quoted]())
	app.Handle("tagged", echo[Tagged]())
	app.Handle("promoted", echo[Promoted]())
	app.Handle("nested", echo[Nested]())
	app.Handle("settable", echo[Settable]())
	app.Handle("points", echo[Points]())
	app.Use("embed", gosolid.NewMiddleware(func(context.Context, *http.Request, EmbedRule) (string, EmbedCtx, error) {
		return "", EmbedCtx{}, nil
	}))
	app.Use("mode", gosolid.NewMiddleware(func(context.Context, *http.Request, ModeRule) (string, ModeCtx, error) {
		return "", ModeCtx{}, nil
	}))
}
