// The C surface package quickjs calls. bridge.c is the only C file that
// touches JSValue: QuickJS value helpers are static inline functions cgo
// can't call, and keeping refcounting on the C side keeps it out of Go.
//
// Functions that return int return 0 (or a count) on success and -1 on
// failure. On failure *err holds a malloc'd message the caller frees.
#ifndef GOSOLID_QJS_BRIDGE_H
#define GOSOLID_QJS_BRIDGE_H

#include <stddef.h>
#include <stdint.h>

typedef struct qjs_engine qjs_engine;

// The quickjs-ng version compiled into the binary, such as "0.18.0".
const char *qjs_version(void);

// qjs_new creates a runtime and one context. handle is a cgo.Handle passed
// back to host callbacks. A zero mem_limit or max_stack leaves QuickJS's
// default. Returns NULL if QuickJS can't allocate the runtime or context.
// The context has one extra global, __qjsSameClass(a, b), which reports
// whether two objects share an internal class. prelude/host.js captures and
// deletes it.
qjs_engine *qjs_new(uintptr_t handle, size_t mem_limit, size_t max_stack);
void qjs_free(qjs_engine *e);

// qjs_set_interrupt sets or clears the interrupt flag. While it is set,
// running JS throws an uncatchable "interrupted" error at the next check.
// Safe to call from any thread.
void qjs_set_interrupt(qjs_engine *e, int on);

// qjs_eval runs src as a global script. On success *out holds the result
// converted to a string (malloc'd, *out_len bytes, NUL-terminated).
int qjs_eval(qjs_engine *e, const char *src, size_t len, const char *file,
             char **out, size_t *out_len, char **err);

// qjs_compile compiles src to .qjsb bytecode without running it. Free the
// result with qjs_free_buf.
uint8_t *qjs_compile(qjs_engine *e, const char *src, size_t len, const char *file,
                     size_t *out_len, char **err);
void qjs_free_buf(qjs_engine *e, uint8_t *buf);

// qjs_eval_bytecode loads bytecode from qjs_compile and runs it. Only pass
// bytecode this process compiled: QuickJS doesn't validate it.
int qjs_eval_bytecode(qjs_engine *e, const uint8_t *buf, size_t len, char **err);

// qjs_pump runs queued promise jobs until the queue is empty and returns
// how many ran.
int qjs_pump(qjs_engine *e, char **err);

// qjs_call calls the global function fn with the elements of args_json, a
// JSON array, as its arguments. args_json must be NUL-terminated at
// args_json[len]. The function's return value is discarded.
int qjs_call(qjs_engine *e, const char *fn, const char *args_json, size_t len, char **err);

// qjs_register_host defines a global JS function name(arg) that calls the
// Go host function with this id. The argument reaches Go as a string; the
// Go side returns a string or throws an Error with its message.
int qjs_register_host(qjs_engine *e, const char *name, int32_t id, char **err);

// qjs_lock_global makes the global property name read-only and
// non-configurable, keeping its current value. It works from C, so a script
// that replaced Object.defineProperty can't stop it.
int qjs_lock_global(qjs_engine *e, const char *name, char **err);

// Bytes QuickJS has allocated for this runtime.
size_t qjs_memory_used(qjs_engine *e);

// Bytes the runtime's allocator holds, the figure JS_SetMemoryLimit caps.
// It walks the heap, so it costs time in proportion to the object count.
size_t qjs_heap_size(qjs_engine *e);

// qjs_run_gc frees unreachable cycles that refcounting alone can't.
void qjs_run_gc(qjs_engine *e);

#endif
