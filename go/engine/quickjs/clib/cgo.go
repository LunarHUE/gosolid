//go:build cgo

package clib

// -w silences warnings in the vendored sources, which we don't patch.
// quickjs-amalgam.c is the only .c file here, so cgo compiles exactly it.
//
// The stack protector, _FORTIFY_SOURCE and stack clash protection turn some
// memory bugs in the interpreter into a clean abort. NDEBUG stays unset on
// purpose: a failed QuickJS assert() stops the process, which beats running
// on with a corrupted heap.

/*
#cgo CFLAGS: -O2 -std=gnu11 -w -fstack-protector-strong -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2
#cgo linux CFLAGS: -fstack-clash-protection
#cgo LDFLAGS: -lm -lpthread
*/
import "C"
