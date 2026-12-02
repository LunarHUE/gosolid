package main

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func main() {
	app, _ := gosolid.New()
	var e gosolid.Endpoint = gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil })
	app.Handle("count", e)
	app.Handle("count", gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
	app.Handle("count", gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
}
