// Package promoted registers loaders whose structs promote fields from
// embedded structs.
package promoted

import (
	"context"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Audit struct {
	CreatedBy string `json:"createdBy"`
}

type Doc struct {
	ID string `json:"id"`
	*Audit
}

type Deep struct {
	Code int `json:"code"`
}

type Middle struct{ Deep }

type Shallow struct {
	Code string `json:"code"`
}

// Product declares the deeper code first; the shallower one wins.
type Product struct {
	Middle
	Shallow
}

type Left struct {
	Same  string `json:"same"`
	Label string
	L     string `json:"l"`
}

type Right struct {
	Same string `json:"same"`
	Name bool   `json:"Label"`
	R    string `json:"r"`
}

// Conflict drops same, which is tagged twice at one depth, and takes Label
// from the tagged field.
type Conflict struct {
	Left
	Right
}

type Hidden struct {
	Bad chan int `json:"value"`
	Own string   `json:"own"`
}

// Shadow hides a field that has no JSON encoding.
type Shadow struct {
	Hidden
	Value string `json:"value"`
}

type Shared struct {
	X string `json:"x"`
}

type ViaA struct {
	Shared
	A string `json:"a"`
}

type ViaB struct {
	*Shared
	B string `json:"b"`
}

// Diamond reaches Shared twice at one depth, so x is dropped.
type Diamond struct {
	ViaA
	ViaB
}

type Inner struct {
	Deepest string `json:"deepest"`
}

type Outer struct{ Inner }

// Chain promotes deepest through a pointer two levels up.
type Chain struct {
	*Outer
	ID string `json:"id"`
}

type base struct {
	Kind string `json:"kind"`
}

// Lower promotes from an unexported struct.
type Lower struct {
	base
	ID string `json:"id"`
}

// Loop embeds itself through Link, whose field may be missing.
type Loop struct {
	*Link
	ID string `json:"id"`
}

type Link struct {
	*Loop
	Next string `json:"next"`
}

// Samples holds values of each loader's output.
var Samples = map[string][]any{
	"doc":      {Doc{ID: "d1"}, Doc{ID: "d1", Audit: &Audit{CreatedBy: "grace"}}},
	"product":  {Product{Middle{Deep{1}}, Shallow{"SKU-1"}}},
	"conflict": {Conflict{}},
	"shadow":   {Shadow{Value: "v"}},
	"diamond":  {Diamond{}, Diamond{ViaB: ViaB{Shared: &Shared{}}}},
	"chain":    {Chain{}, Chain{Outer: &Outer{}}},
	"lower":    {Lower{base: base{Kind: "k"}}},
	"loop":     {Loop{}, Loop{Link: &Link{Loop: &Loop{}}}},
}

func Register(app *gosolid.App) {
	app.Handle("doc", gosolid.NewLoader(func(_ context.Context, in Doc) (Doc, error) { return in, nil }))
	app.Handle("product", gosolid.NewLoaderNoInput(func(context.Context) (Product, error) { return Product{}, nil }))
	app.Handle("conflict", gosolid.NewLoaderNoInput(func(context.Context) (Conflict, error) { return Conflict{}, nil }))
	app.Handle("shadow", gosolid.NewLoaderNoInput(func(context.Context) (Shadow, error) { return Shadow{}, nil }))
	app.Handle("diamond", gosolid.NewLoaderNoInput(func(context.Context) (Diamond, error) { return Diamond{}, nil }))
	app.Handle("chain", gosolid.NewLoaderNoInput(func(context.Context) (Chain, error) { return Chain{}, nil }))
	app.Handle("lower", gosolid.NewLoaderNoInput(func(context.Context) (Lower, error) { return Lower{}, nil }))
	app.Handle("loop", gosolid.NewLoaderNoInput(func(context.Context) (Loop, error) { return Loop{}, nil }))
}
