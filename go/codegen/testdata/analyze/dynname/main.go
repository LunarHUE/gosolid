package main

import (
	"context"
	"os"

	"github.com/lunarhue/solidgo/go/solidgo"
)

func main() {
	app := solidgo.New(nil)
	name := os.Getenv("NAME")
	app.Handle(name, solidgo.NewLoaderNoInput(func(context.Context) (int, error) { return 0, nil }))
}
