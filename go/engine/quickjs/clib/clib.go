// Package clib will hold the quickjs-ng C amalgamation, compiled by cgo.
//
// It is a package of its own so cgo compiles the large C sources only when
// they change: edits to the Go side of the engine then rebuild in about two
// seconds instead of about a minute. Nothing outside engine/quickjs should
// import it.
//
// For now it pins the upstream version and contains no C code, so the
// module still builds with CGO_ENABLED=0.
package clib

// Version is the quickjs-ng release the amalgamation will be taken from.
const Version = "0.18.0"
