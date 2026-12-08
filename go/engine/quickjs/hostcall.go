//go:build cgo

package quickjs

// Callbacks from bridge.c. This file's preamble may only declare, never
// define, C code, because it has an //export.

/*
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
*/
import "C"

import (
	"fmt"
	"runtime/cgo"
)

// goHostCall runs the host function with the given id. It sets *res to a
// malloc'd, NUL-terminated result, or to the error message when it returns non-zero. It runs
// on the goroutine that is inside the cgo call into QuickJS.
//
//export goHostCall
func goHostCall(h C.uintptr_t, id C.int32_t, arg *C.char, n C.size_t, res **C.char, resLen *C.size_t) (rc C.int) {
	reply := func(s string, code C.int) {
		*res = C.CString(s)
		*resLen = C.size_t(len(s))
		rc = code
	}
	// A panic must not unwind through the C frames of the interpreter.
	defer func() {
		if p := recover(); p != nil {
			reply(fmt.Sprint("host function panicked: ", p), 1)
		}
	}()
	e, ok := cgo.Handle(h).Value().(*engine)
	if !ok || int(id) < 0 || int(id) >= len(e.hosts) {
		reply("unknown host function", 1)
		return rc
	}
	out, err := e.hosts[id](C.GoStringN(arg, C.int(n)))
	if err != nil {
		reply(err.Error(), 1)
		return rc
	}
	reply(out, 0)
	return rc
}
