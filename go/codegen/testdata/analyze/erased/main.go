package main

import (
	"context"

	"github.com/lunarhue/solidgo/go/solidgo"
)

func main() {
	app, _ := solidgo.New()
	var e solidgo.Endpoint = solidgo.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil })
	app.Handle("count", e)
	app.Handle("count", solidgo.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
	app.Handle("count", solidgo.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
}
