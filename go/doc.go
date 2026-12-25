// Package sdk is the root of the GoSolid Go module. It exports nothing: apps
// import github.com/lunarhue/gosolid/go/gosolid and
// github.com/lunarhue/gosolid/go/engine/quickjs.
//
// It exists so this command also adds the go.sum entries of the modules the
// QuickJS engine needs:
//
//	go get github.com/lunarhue/gosolid/go@latest
package sdk

import (
	// go get only adds go.sum entries for what the packages it names import.
	// Import one package here from each module that code under engine/ requires.
	_ "golang.org/x/net/idna"
)
