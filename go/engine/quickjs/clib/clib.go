//go:build cgo

// Package clib compiles the vendored quickjs-ng amalgamation with cgo. It
// has no Go API beyond [Version]: package quickjs blank-imports it for the C
// symbols and includes quickjs.h from this directory.
//
// The 3 MB amalgamation lives in a package of its own so the Go build cache
// compiles it once. Editing Go code or bridge.c in engine/quickjs then
// rebuilds in about two seconds instead of about a minute. Nothing outside
// engine/quickjs should import it.
//
// The C sources are copied unmodified from the quickjs-ng release; see
// README.md for the source URL and checksums.
package clib

// Version is the quickjs-ng release the amalgamation was taken from. A test
// checks it against the QJS_VERSION_* macros in quickjs.h.
const Version = "0.18.0"
