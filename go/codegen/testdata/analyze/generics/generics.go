// Package generics registers instances of generic types with every kind of
// type argument.
package generics

import (
	"context"
	"io"

	dot "github.com/lunarhue/gosolid/go/codegen/testdata/analyze/generics/dot.v1"
	"github.com/lunarhue/gosolid/go/gosolid"
)

type (
	Page[T any] struct {
		Items []T `json:"items"`
	}
	Pair[K, V any] struct {
		Key K `json:"key"`
		Val V `json:"val"`
	}
	// Only has one instance, so it keeps its name.
	Only[T any] struct {
		Val T `json:"val"`
	}
	// Tag never holds a T.
	Tag[T any] struct {
		ID string `json:"id"`
	}
	// Tree becomes a type alias.
	Tree[T any] map[string]Tree[T]
)

type (
	User struct {
		ID string `json:"id"`
	}
	Order struct {
		Number string `json:"number"`
	}
	// OrderPage has the name Page[Order] asks for.
	OrderPage struct {
		Paper string `json:"paper"`
	}
	// Level encodes as text and decodes as a number.
	Level int

	hidden struct{}
	users  = []User
	Reader interface {
		io.Reader
		private(byte, ...rune) (n int, err error)
	}
)

func (Level) MarshalText() ([]byte, error) { return []byte("low"), nil }

func load[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func Register(app *gosolid.App) {
	app.Handle("only", load[Only[User]]())
	app.Handle("orderpage", load[OrderPage]())
	app.Handle("page.any", load[Page[any]]())
	app.Handle("page.array", load[Page[[3]User]]())
	app.Handle("page.byte", load[Page[byte]]())
	app.Handle("page.dot", load[Page[dot.User]]())
	app.Handle("page.level", echo[Page[Level]]())
	app.Handle("page.map", load[Page[map[string]*User]]())
	app.Handle("page.nested", load[Page[Page[User]]]())
	app.Handle("page.order", load[Page[Order]]())
	app.Handle("page.reader", load[Page[Reader]]())
	app.Handle("page.slice", load[Page[users]]())
	app.Handle("page.struct", load[Page[struct {
		A    int `json:"a],\""`
		b, C *User
		hidden
		*Order `json:"order"`
	}]]())
	app.Handle("page.user", load[Page[User]]())
	app.Handle("pair.order", load[Pair[string, Order]]())
	app.Handle("pair.user", load[Pair[string, User]]())
	app.Handle("tag.chan", load[Tag[chan (<-chan int)]]())
	app.Handle("tag.empty", load[Tag[struct{}]]())
	app.Handle("tag.error", load[Tag[error]]())
	app.Handle("tag.func", load[Tag[func(int, ...User) (string, error)]]())
	app.Handle("tag.iface", load[Tag[interface {
		Z()
		a(func(int) string)
		io.Reader
	}]]())
	app.Handle("tag.recv", load[Tag[<-chan int]]())
	app.Handle("tag.send", load[Tag[chan<- Pair[rune, any]]]())
	app.Handle("tree.int", load[Tree[int]]())
	app.Handle("tree.user", load[Tree[User]]())
}
