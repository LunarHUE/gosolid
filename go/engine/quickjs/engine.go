//go:build cgo

package quickjs

/*
#cgo CFLAGS: -O2 -std=gnu11 -Wall -Wextra -I${SRCDIR}/clib
#cgo CFLAGS: -fstack-protector-strong -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2
#cgo linux CFLAGS: -fstack-clash-protection
#include <stdlib.h>
#include "bridge.h"
*/
import "C"

import (
	"errors"
	"runtime/cgo"
	"sync"
	"unsafe"

	// Links the quickjs-ng amalgamation. It's a separate package so the
	// build cache keeps its object file when only this package changes.
	_ "github.com/lunarhue/gosolid/go/engine/quickjs/clib"
)

// engineConfig holds the per-engine C-level ceilings. Zero fields take
// their values from [DefaultLimits].
type engineConfig struct {
	memoryLimit  uint64
	maxStackSize uint64
}

// hostFunc handles a call from JS to a function registered with
// [engine.register]. A returned error becomes a thrown JS Error.
type hostFunc func(arg string) (string, error)

// engine is one quickjs-ng runtime with one context. Methods must run on
// one goroutine at a time, though it may change OS threads between calls.
// The exceptions are interrupt and clearInterrupt, which may run alongside
// any method except close.
type engine struct {
	c      *C.qjs_engine
	handle cgo.Handle
	hosts  []hostFunc
	once   sync.Once
}

var errEngineClosed = errors.New("quickjs: engine closed")

// jsError is an uncaught JS exception. Message includes the JS stack when
// the thrown value had one.
type jsError struct{ msg string }

func (e *jsError) Error() string { return "quickjs: " + e.msg }

func newEngine(cfg engineConfig) (*engine, error) {
	l := Limits{MemoryLimitBytes: cfg.memoryLimit, MaxStackSizeBytes: cfg.maxStackSize}.withDefaults()
	e := &engine{}
	e.handle = cgo.NewHandle(e)
	e.c = C.qjs_new(C.uintptr_t(e.handle), C.size_t(l.MemoryLimitBytes), C.size_t(l.MaxStackSizeBytes))
	if e.c == nil {
		e.handle.Delete()
		return nil, errors.New("quickjs: cannot allocate runtime")
	}
	return e, nil
}

// close frees the runtime. It is safe to call more than once.
func (e *engine) close() {
	e.once.Do(func() {
		C.qjs_free(e.c)
		e.c = nil
		e.handle.Delete()
	})
}

// interrupt makes running JS throw an uncatchable error at its next
// interrupt check, and keeps doing so until clearInterrupt.
func (e *engine) interrupt()      { C.qjs_set_interrupt(e.c, 1) }
func (e *engine) clearInterrupt() { C.qjs_set_interrupt(e.c, 0) }

// eval runs src as a global script and returns the completion value
// converted to a string.
func (e *engine) eval(src, file string) (string, error) {
	if e.c == nil {
		return "", errEngineClosed
	}
	csrc, cfile := C.CString(src), C.CString(file)
	defer C.free(unsafe.Pointer(csrc))
	defer C.free(unsafe.Pointer(cfile))
	var out, cerr *C.char
	var n C.size_t
	if C.qjs_eval(e.c, csrc, C.size_t(len(src)), cfile, &out, &n, &cerr) != 0 {
		return "", takeErr(cerr)
	}
	defer C.free(unsafe.Pointer(out))
	return C.GoStringN(out, C.int(n)), nil
}

// compile turns src into .qjsb bytecode without running it.
func (e *engine) compile(src, file string) ([]byte, error) {
	if e.c == nil {
		return nil, errEngineClosed
	}
	csrc, cfile := C.CString(src), C.CString(file)
	defer C.free(unsafe.Pointer(csrc))
	defer C.free(unsafe.Pointer(cfile))
	var cerr *C.char
	var n C.size_t
	buf := C.qjs_compile(e.c, csrc, C.size_t(len(src)), cfile, &n, &cerr)
	if buf == nil {
		return nil, takeErr(cerr)
	}
	defer C.qjs_free_buf(e.c, buf)
	return C.GoBytes(unsafe.Pointer(buf), C.int(n)), nil
}

// evalBytecode runs bytecode from compile. QuickJS trusts bytecode, so it
// must come from this process, never from a request.
func (e *engine) evalBytecode(code []byte) error {
	if e.c == nil {
		return errEngineClosed
	}
	if len(code) == 0 {
		return errors.New("quickjs: empty bytecode")
	}
	var cerr *C.char
	// code has no Go pointers inside and C doesn't keep it past the call.
	if C.qjs_eval_bytecode(e.c, (*C.uint8_t)(unsafe.Pointer(&code[0])), C.size_t(len(code)), &cerr) != 0 {
		return takeErr(cerr)
	}
	return nil
}

// pump runs queued promise jobs until none are left and returns how many
// ran.
func (e *engine) pump() (int, error) {
	if e.c == nil {
		return 0, errEngineClosed
	}
	var cerr *C.char
	n := C.qjs_pump(e.c, &cerr)
	if n < 0 {
		return 0, takeErr(cerr)
	}
	return int(n), nil
}

// call calls the global function fn with args, a JSON array, as its
// arguments.
func (e *engine) call(fn string, args []byte) error {
	if e.c == nil {
		return errEngineClosed
	}
	cfn := C.CString(fn)
	defer C.free(unsafe.Pointer(cfn))
	// C.CString adds the NUL terminator JS_ParseJSON needs.
	cargs := C.CString(string(args))
	defer C.free(unsafe.Pointer(cargs))
	var cerr *C.char
	if C.qjs_call(e.c, cfn, cargs, C.size_t(len(args)), &cerr) != 0 {
		return takeErr(cerr)
	}
	return nil
}

// register defines a global JS function name(arg) that calls fn.
func (e *engine) register(name string, fn hostFunc) error {
	if e.c == nil {
		return errEngineClosed
	}
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname))
	id := len(e.hosts)
	e.hosts = append(e.hosts, fn)
	var cerr *C.char
	if C.qjs_register_host(e.c, cname, C.int32_t(id), &cerr) != 0 {
		e.hosts = e.hosts[:id]
		return takeErr(cerr)
	}
	return nil
}

// lockGlobal makes the global property name read-only and
// non-configurable.
func (e *engine) lockGlobal(name string) error {
	if e.c == nil {
		return errEngineClosed
	}
	cname := C.CString(name)
	defer C.free(unsafe.Pointer(cname))
	var cerr *C.char
	if C.qjs_lock_global(e.c, cname, &cerr) != 0 {
		return takeErr(cerr)
	}
	return nil
}

// memoryUsed reports the bytes QuickJS has allocated for this runtime.
func (e *engine) memoryUsed() int {
	if e.c == nil {
		return 0
	}
	return int(C.qjs_memory_used(e.c))
}

// heapSize reports the bytes the runtime's allocator holds, the figure
// the memory limit counts against.
func (e *engine) heapSize() uint64 {
	if e.c == nil {
		return 0
	}
	return uint64(C.qjs_heap_size(e.c))
}

// collect runs QuickJS's cycle collector.
func (e *engine) collect() {
	if e.c != nil {
		C.qjs_run_gc(e.c)
	}
}

// takeErr turns a bridge error message into a Go error and frees it.
func takeErr(msg *C.char) error {
	if msg == nil {
		return &jsError{msg: "unknown error"}
	}
	defer C.free(unsafe.Pointer(msg))
	return &jsError{msg: C.GoString(msg)}
}

// version reports the quickjs-ng version linked into the binary.
func version() string { return C.GoString(C.qjs_version()) }
