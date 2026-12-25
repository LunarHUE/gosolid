// Package owners registers types that share a name, to check which of them
// gets it.
package owners

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	xmodels "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/owners/x/models"
	ymodels "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/owners/y/models"
	"github.com/lunarhue/gosolid/go/gosolid"
)

type NumberInput struct {
	N json.Number `json:"n" gosolid:"enum=1|2"`
}

type Page[T any] struct {
	Items []T `json:"items"`
}

// The fields below have other TypeScript types than they had in 0.3.3.
type (
	Fa struct {
		A *time.Time `json:"a"`
	}
	Fb struct {
		B []byte `json:"b"`
	}
	Fc struct {
		C json.Number `json:"c"`
	}
	Fd struct {
		D xmodels.Level `json:"d"`
	}
	Fe struct {
		E *int `json:"e,string"`
	}
	Ff struct {
		*Fg
		F string `json:"f"`
	}
	Fg struct {
		G string `json:"g"`
	}
	Fh struct {
		H string `json:"h"`
	}
)

type Box[T any] struct {
	V T `json:"v,string"`
}

// Phantom has the same shape for every T.
type Phantom[T any] struct {
	ID string `json:"id"`
}

// Mode encodes as text and checks the JSON it reads.
type Mode int

func (m Mode) MarshalText() ([]byte, error) {
	if m == 1 {
		return []byte("on"), nil
	}
	return []byte("off"), nil
}

func (m *Mode) UnmarshalJSON(b []byte) error {
	switch string(b) {
	case `"on"`:
		*m = 1
	case `"off"`:
		*m = 0
	default:
		return errors.New("unknown mode")
	}
	return nil
}

type (
	ModeRule struct {
		Mode Mode  `json:"mode" gosolid:"enum=on|off"`
		Ptr  *Mode `json:"ptr" gosolid:"enum=on|off"`
	}
	ModeCtx struct {
		User *string `json:"user" gosolid:"nonnull=mode:on"`
	}
)

func load[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func take[T any]() *gosolid.Loader[T, string] {
	return gosolid.NewLoader(func(context.Context, T) (string, error) { return "", nil })
}

func Register(app *gosolid.App) {
	app.Handle("number", take[NumberInput]())
	app.Handle("xfilter", echo[xmodels.Filter]())
	app.Handle("yfilter", load[ymodels.Filter]())
	app.Handle("pageA", load[Page[Fa]]())
	app.Handle("pageB", take[Page[Fb]]())
	app.Handle("pageC", load[Page[Fc]]())
	app.Handle("pageD", echo[Page[Fd]]())
	app.Handle("pageE", take[Page[Fe]]())
	app.Handle("pageF", load[Page[Ff]]())
	app.Handle("pageG", take[Page[Fg]]())
	app.Handle("pageH", load[Page[Fh]]())
	app.Handle("boxInt", echo[Box[int]]())
	app.Handle("boxString", echo[Box[string]]())
	app.Handle("phantomA", load[Phantom[Fa]]())
	app.Handle("phantomB", load[Phantom[Fb]]())
	app.Handle("mode", echo[ModeRule]())
	app.Use("mode", gosolid.NewMiddleware(func(context.Context, *http.Request, ModeRule) (string, ModeCtx, error) {
		return "", ModeCtx{}, nil
	}))
}
