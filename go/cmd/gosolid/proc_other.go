//go:build !unix

package main

import (
	"context"
	"errors"
)

// The Vite plugin records the dev server only on Unix, where it runs in
// its own process group.
var errStopUnsupported = errors.New("stopping the dev server is only supported on Unix")

func processAlive(int) (bool, error) { return false, errStopUnsupported }

func runsBinary(context.Context, int, string) bool { return false }

func signalServer(int, bool) {}

func killGroup(int) {}
