// Package wire registers loaders whose types have a JSON encoding that
// differs from their Go kind.
package wire

import (
	"context"
	"encoding"
	"net/netip"
	"time"

	"github.com/lunarhue/gosolid/go/gosolid"
)

type Handle uintptr

type Uintptrs struct {
	Value  uintptr            `json:"value"`
	Ptr    *uintptr           `json:"ptr"`
	List   []uintptr          `json:"list"`
	Named  Handle             `json:"named"`
	Keys   map[uintptr]string `json:"keys"`
	Quoted uintptr            `json:"quoted,string"`
}

// Role is a byte that encodes as text.
type Role uint8

func (r Role) MarshalText() ([]byte, error) {
	if r == 0 {
		return []byte("viewer"), nil
	}
	return []byte("admin"), nil
}

func (r *Role) UnmarshalText(b []byte) error {
	*r = 0
	if string(b) == "admin" {
		*r = 1
	}
	return nil
}

// PtrRole is a byte whose pointer encodes as text.
type PtrRole uint8

func (r *PtrRole) MarshalText() ([]byte, error) { return Role(*r).MarshalText() }

func (r *PtrRole) UnmarshalText(b []byte) error { return (*Role)(r).UnmarshalText(b) }

// Flag is a byte that encodes as a JSON boolean.
type Flag uint8

func (f Flag) MarshalJSON() ([]byte, error) {
	if f == 0 {
		return []byte("false"), nil
	}
	return []byte("true"), nil
}

type (
	Plain uint8
	Blob  []byte
)

type Pointers struct {
	Time  *time.Time            `json:"time"`
	Omit  *time.Time            `json:"omit,omitempty"`
	Times []*time.Time          `json:"times"`
	Zones map[string]*time.Time `json:"zones"`
	Deep  **time.Time           `json:"deep"`
	Addr  *netip.Addr           `json:"addr"`
	Role  *Role                 `json:"role"`
}

type Bytes struct {
	Data     []byte    `json:"data"`
	Blob     Blob      `json:"blob"`
	Plain    []Plain   `json:"plain"`
	Chunks   [][]byte  `json:"chunks"`
	Ptr      *[]byte   `json:"ptr"`
	Hash     [2]byte   `json:"hash"`
	Roles    []Role    `json:"roles"`
	PtrRoles []PtrRole `json:"ptrRoles"`
	Pair     [2]Role   `json:"pair"`
}

type Flags struct {
	Flags []Flag `json:"flags"`
	Ptr   *Flag  `json:"ptr"`
}

type Text struct {
	Any encoding.TextMarshaler `json:"any"`
}

// load returns a loader of T's zero value.
func load[T any]() *gosolid.Loader[struct{}, T] {
	return gosolid.NewLoaderNoInput(func(context.Context) (T, error) {
		var v T
		return v, nil
	})
}

// echo returns a loader that sends its input back.
func echo[T any]() *gosolid.Loader[T, T] {
	return gosolid.NewLoader(func(_ context.Context, in T) (T, error) { return in, nil })
}

func Register(app *gosolid.App) {
	app.Handle("time", echo[*time.Time]())
	app.Handle("pointers", echo[Pointers]())
	app.Handle("bytes", echo[Bytes]())
	app.Handle("flags", load[Flags]())
	app.Handle("text", load[Text]())
	app.Handle("uintptr", echo[uintptr]())
	app.Handle("uintptrs", echo[Uintptrs]())
}
