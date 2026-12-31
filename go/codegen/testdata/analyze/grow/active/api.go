// Package api returns two instances of Page. The packages next to it differ
// only in the fields of User.
package api

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Page[T any] struct {
	Items []T `json:"items"`
	Total int `json:"total"`
}

type User struct {
	ID     string `json:"id"`
	Active bool   `json:"active"`
}

type Order struct {
	Number string `json:"number"`
}

func load[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

func Register(app *gosolid.App) {
	app.Handle("orders.list", load[Page[Order]]())
	app.Handle("users.list", load[Page[User]]())
}
