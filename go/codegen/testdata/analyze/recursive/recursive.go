// Package recursive registers loaders whose map, slice, array and pointer
// types contain themselves.
package recursive

import (
	"context"
	"net/http"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Dir map[string]Dir

type Tree []Tree

// The unnamed wrapper repeats before the named type when entered through Roots.
type Branch map[string][]Branch
type Links []*Links

type Roots struct {
	Branches []Branch `json:"branches"`
	Links    *Links   `json:"links"`
}

// A and B contain each other.
type (
	A map[string]B
	B map[string]A
)

type (
	PtrDir       map[string]*PtrDir
	Pair         [2]*Pair
	Ptr          *[]Ptr
	ListMap      []map[string]ListMap
	Index[T any] map[string]Index[T]
)

// Outer leads to a cycle without being part of it.
type Outer []Dir

// Folder and Folders contain each other, so Folders needs no alias.
type (
	Folder struct {
		Children Folders `json:"children"`
		Dirs     Dir     `json:"dirs"`
	}
	Folders map[string]Folder
)

type hidden map[string]hidden

type Rule struct {
	Mode string `json:"mode" gosolid:"enum=on|off"`
}

type Ctx struct {
	Dir  Dir  `json:"dir" gosolid:"nonnull=mode:on"`
	Tree Tree `json:"tree" gosolid:"nonnull=mode:on"`
}

// zero returns a loader of T's zero value.
func zero[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

func Register(app *gosolid.App) {
	app.Handle("dir", zero[Dir]())
	app.Handle("dirs", zero[[]Dir]())
	app.Handle("roots", zero[Roots]())
	app.Handle("tree", zero[Tree]())
	app.Handle("trees", zero[[]Tree]())
	app.Handle("a", zero[A]())
	app.Handle("b", zero[B]())
	app.Handle("ptrDir", zero[PtrDir]())
	app.Handle("pair", zero[Pair]())
	app.Handle("ptr", zero[Ptr]())
	app.Handle("listMap", zero[ListMap]())
	app.Handle("index", zero[Index[int]]())
	app.Handle("outer", zero[Outer]())
	app.Handle("folder", zero[Folder]())
	app.Handle("folders", zero[Folders]())
	app.Handle("hidden", zero[hidden]())
	app.Use("mw", gosolid.NewMiddleware(func(context.Context, *http.Request, Rule) (Ctx, Ctx, error) {
		return Ctx{}, Ctx{}, nil
	}))
}
