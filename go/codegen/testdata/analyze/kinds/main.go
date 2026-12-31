// Package main registers server functions made in every way that sets a kind.
package main

import (
	"context"
	"encoding/json"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type input struct {
	ID string `json:"id"`
}

func text(context.Context, input) (string, error)         { return "", nil }
func raw(context.Context, input) (json.RawMessage, error) { return nil, nil }

const rawKind = gosolid.KindRawLoader

var jsonLoader = gosolid.NewLoader(raw)

func hidden() *gosolid.Func[input, string]              { return gosolid.NewFunc(text) }
func hiddenJSON() *gosolid.Func[input, json.RawMessage] { return gosolid.NewRawLoader(raw) }

func register(app *gosolid.App) {
	app.Handle("func.default", gosolid.NewFunc(text))
	app.Handle("func.raw", gosolid.NewFunc(raw, gosolid.WithKind(rawKind)))
	app.Handle("func.typeargs", gosolid.NewFunc[input, string](text, gosolid.WithKind(gosolid.KindRawLoader)))
	app.Handle("loader", gosolid.NewLoader(text))
	app.Handle("loader.json", gosolid.NewLoader(raw))
	app.Handle("loader.noinput", gosolid.NewLoaderNoInput(func(context.Context) (json.RawMessage, error) { return nil, nil }))
	app.Handle("loader.raw", gosolid.NewLoader(text, gosolid.WithKind(gosolid.KindRawLoader)))
	app.Handle("raw", gosolid.NewRawLoader(raw))
	rawLoader := gosolid.NewRawLoader(raw)
	again := (rawLoader)
	app.Handle("raw.variable", again)
	app.Handle("json.variable", jsonLoader)
	app.Handle("hidden", hidden())
	app.Handle("hidden.json", hiddenJSON())
	twice := gosolid.NewLoader(raw)
	twice = gosolid.NewRawLoader(raw)
	app.Handle("reassigned", twice)
}

func main() {
	app, err := gosolid.New()
	if err != nil {
		panic(err)
	}
	register(app)
}
