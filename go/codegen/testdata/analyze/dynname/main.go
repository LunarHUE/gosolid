package main

import (
	"context"
	"os"

	"github.com/lunarhue/gosolid/go/gosolid"
)

func main() {
	app, _ := gosolid.New()
	name := os.Getenv("NAME")
	app.Handle(name, gosolid.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
}
