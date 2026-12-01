package clib

// -w silences warnings in the vendored sources, which we don't patch.
// quickjs-amalgam.c is the only .c file here, so cgo compiles exactly it.

/*
#cgo CFLAGS: -O2 -std=gnu11 -w
#cgo LDFLAGS: -lm -lpthread
*/
import "C"
