package main

import (
	"context"

	"github.com/lunarhue/solidgo/go/solidgo"
)

func register[T any](app *solidgo.App) {
	app.Handle("value", solidgo.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	}))
}

func main() {
	app, _ := solidgo.New()
	register[int](app)
	app.Handle("events", solidgo.NewLoaderNoInput(func(context.Context) (chan int, error) { return nil, nil }))
}
