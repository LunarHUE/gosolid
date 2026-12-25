// Package embedded registers loaders whose structs embed themselves.
package embedded

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Node struct {
	*Node
	Title string `json:"title"`
}

// A and B embed each other.
type A struct {
	*B
	Title string `json:"title"`
}

type B struct {
	*A
	Name string `json:"name"`
}

type List[T any] struct {
	*List[T]
	Items []T `json:"items"`
}

// Tree refers to itself through a plain field and a named embedded one.
type Tree struct {
	*Tree `json:"parent"`
	Next  *Tree  `json:"next"`
	Title string `json:"title"`
}

func Register(app *gosolid.App) {
	app.Handle("node", gosolid.NewLoaderNoInput(func(context.Context) (Node, error) { return Node{}, nil }))
	app.Handle("a", gosolid.NewLoaderNoInput(func(context.Context) (A, error) { return A{}, nil }))
	app.Handle("b", gosolid.NewLoaderNoInput(func(context.Context) (B, error) { return B{}, nil }))
	app.Handle("list", gosolid.NewLoaderNoInput(func(context.Context) (List[string], error) { return List[string]{}, nil }))
	app.Handle("tree", gosolid.NewLoaderNoInput(func(context.Context) (Tree, error) { return Tree{}, nil }))
}
