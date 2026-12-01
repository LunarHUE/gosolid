package main

import (
	"context"
	"os"

	"github.com/lunarhue/solidgo/go/solidgo"
)

func main() {
	app, _ := solidgo.New()
	name := os.Getenv("NAME")
	app.Handle(name, solidgo.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
}
