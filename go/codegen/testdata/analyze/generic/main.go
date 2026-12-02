package main

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func register[T any](app *gosolid.App) {
	app.Handle("value", gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	}))
}

func main() {
	app, _ := gosolid.New()
	register[int](app)
	app.Handle("events", gosolid.NewLoaderNoInput(func(context.Context) (chan int, error) { return nil, nil }))
}
