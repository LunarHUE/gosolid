// For pthread_getattr_np.
#define _GNU_SOURCE

#include <pthread.h>
#include <stdlib.h>
#include <string.h>

#include "quickjs.h"
#include "bridge.h"
#include "_cgo_export.h"

struct qjs_engine {
    JSRuntime *rt;
    JSContext *ctx;
    uintptr_t handle; // cgo.Handle of the Go *engine
    size_t max_stack; // configured JS stack limit, 0 for none
    int interrupt;    // read by QuickJS, written from any thread
};

const char *qjs_version(void) {
    return JS_GetVersion();
}

static int interrupted(qjs_engine *e) {
    return __atomic_load_n(&e->interrupt, __ATOMIC_RELAXED);
}

static int interrupt_cb(JSContext *ctx, void *opaque) {
    (void)ctx;
    qjs_engine *e = opaque;
    return __atomic_load_n(&e->interrupt, __ATOMIC_RELAXED);
}

void qjs_set_interrupt(qjs_engine *e, int on) {
    __atomic_store_n(&e->interrupt, on, __ATOMIC_RELAXED);
}

// Stack kept free below the JS limit for C code QuickJS runs past its last
// check: host calls into Go, libc, and the frame that throws the RangeError.
#define QJS_STACK_RESERVE (64 * 1024)

// The lowest usable address of this thread's stack, above the guard page,
// or 0 when the platform doesn't say. Each thread looks it up once.
static __thread uintptr_t stack_floor;
static __thread int stack_floor_known;

static uintptr_t thread_stack_floor(void) {
    if (stack_floor_known) return stack_floor;
    stack_floor_known = 1;
#if defined(__APPLE__)
    pthread_t self = pthread_self();
    uintptr_t top = (uintptr_t)pthread_get_stackaddr_np(self);
    size_t size = pthread_get_stacksize_np(self);
    if (top > size) stack_floor = top - size;
#elif defined(__linux__)
    pthread_attr_t attr;
    if (pthread_getattr_np(pthread_self(), &attr) == 0) {
        void *addr = NULL;
        size_t size = 0, guard = 0;
        if (pthread_attr_getstack(&attr, &addr, &size) == 0) {
            // glibc already leaves the guard out of the range it reports;
            // skipping it again only costs a page or so.
            pthread_attr_getguardsize(&attr, &guard);
            stack_floor = (uintptr_t)addr + guard;
        }
        pthread_attr_destroy(&attr);
    }
#endif
    return stack_floor;
}

// Goroutines move between OS threads between cgo calls, and QuickJS checks
// stack depth against the stack top of the thread it last saw. Every entry
// point that runs JS re-reads it, so callers needn't lock the OS thread.
//
// The thread's stack can be smaller than max_stack: glibc gives new threads
// 2 MiB under ulimit -s unlimited, and musl 128 KiB. Past the end of the
// stack, recursion would fault instead of throwing a RangeError, so the
// limit shrinks to the room this thread has left.
static void enter(qjs_engine *e) {
    size_t limit = e->max_stack;
    uintptr_t floor = thread_stack_floor();
    char here;
    uintptr_t sp = (uintptr_t)&here;
    if (floor != 0 && sp > floor) {
        size_t room = sp - floor;
        size_t cap = room > QJS_STACK_RESERVE ? room - QJS_STACK_RESERVE : 1;
        // 0 means no limit to QuickJS, so the smallest cap is 1 byte.
        if (limit == 0 || limit > cap) limit = cap;
    }
    JS_SetMaxStackSize(e->rt, limit);
    JS_UpdateStackTop(e->rt);
}

static char *dup_n(const char *s, size_t n) {
    char *out = malloc(n + 1);
    if (!out) return NULL;
    memcpy(out, s, n);
    out[n] = '\0';
    return out;
}

static char *dup_str(const char *s) {
    return dup_n(s, strlen(s));
}

// Formats the pending exception, with its stack when it has one, into a
// malloc'd string.
static char *take_exception(JSContext *ctx) {
    JSValue exc = JS_GetException(ctx);
    const char *msg = JS_ToCString(ctx, exc);
    // Converting can throw too (a toString that throws, or out of memory).
    // Drop that second exception so it doesn't leak into the next call.
    if (!msg) JS_FreeValue(ctx, JS_GetException(ctx));
    const char *stack = NULL;
    JSValue st = JS_UNDEFINED;
    if (JS_IsError(exc)) {
        st = JS_GetPropertyStr(ctx, exc, "stack");
        if (JS_IsException(st)) {
            JS_FreeValue(ctx, JS_GetException(ctx));
            st = JS_UNDEFINED;
        } else if (JS_IsString(st)) {
            stack = JS_ToCString(ctx, st);
            if (!stack) JS_FreeValue(ctx, JS_GetException(ctx));
        }
    }
    const char *m = msg ? msg : "exception";
    size_t mn = strlen(m), sn = stack ? strlen(stack) : 0;
    char *out = malloc(mn + (stack ? sn + 1 : 0) + 1);
    if (out) {
        memcpy(out, m, mn);
        if (stack) {
            out[mn] = '\n';
            memcpy(out + mn + 1, stack, sn);
            out[mn + 1 + sn] = '\0';
        } else {
            out[mn] = '\0';
        }
    }
    if (stack) JS_FreeCString(ctx, stack);
    if (msg) JS_FreeCString(ctx, msg);
    JS_FreeValue(ctx, st);
    JS_FreeValue(ctx, exc);
    return out;
}

// Reports whether two objects have the same internal class (plain object, Map,
// Promise, Proxy, ...). Unlike instanceof or Symbol.toStringTag, scripts can't
// change the answer, and it never runs proxy traps.
static JSValue same_class(JSContext *ctx, JSValueConst this_val, int argc,
                          JSValueConst *argv) {
    (void)this_val;
    return JS_NewBool(ctx, argc >= 2 && JS_IsObject(argv[0]) &&
                               JS_GetClassID(argv[0]) == JS_GetClassID(argv[1]));
}

static int register_same_class(JSContext *ctx) {
    JSValue fn = JS_NewCFunction(ctx, same_class, "__qjsSameClass", 2);
    if (JS_IsException(fn)) return -1;
    JSValue g = JS_GetGlobalObject(ctx);
    int rc = JS_SetPropertyStr(ctx, g, "__qjsSameClass", fn); // takes fn
    JS_FreeValue(ctx, g);
    return rc;
}

qjs_engine *qjs_new(uintptr_t handle, size_t mem_limit, size_t max_stack) {
    qjs_engine *e = calloc(1, sizeof(*e));
    if (!e) return NULL;
    e->handle = handle;
    e->max_stack = max_stack;
    e->rt = JS_NewRuntime();
    if (!e->rt) {
        free(e);
        return NULL;
    }
    if (mem_limit) JS_SetMemoryLimit(e->rt, mem_limit);
    if (max_stack) JS_SetMaxStackSize(e->rt, max_stack);
    JS_SetInterruptHandler(e->rt, interrupt_cb, e);
    e->ctx = JS_NewContext(e->rt);
    if (!e->ctx) {
        JS_FreeRuntime(e->rt);
        free(e);
        return NULL;
    }
    JS_SetContextOpaque(e->ctx, e);
    if (register_same_class(e->ctx) < 0) {
        qjs_free(e);
        return NULL;
    }
    return e;
}

void qjs_free(qjs_engine *e) {
    if (!e) return;
    JS_FreeContext(e->ctx);
    JS_FreeRuntime(e->rt);
    free(e);
}

// JS_Eval needs src[len] == '\0'. The Go side passes C.CString copies.
int qjs_eval(qjs_engine *e, const char *src, size_t len, const char *file,
             char **out, size_t *out_len, char **err) {
    enter(e);
    JSValue v = JS_Eval(e->ctx, src, len, file, JS_EVAL_TYPE_GLOBAL);
    if (JS_IsException(v)) {
        *err = take_exception(e->ctx);
        return -1;
    }
    size_t n;
    const char *s = JS_ToCStringLen(e->ctx, &n, v);
    JS_FreeValue(e->ctx, v);
    if (!s) {
        *err = take_exception(e->ctx);
        return -1;
    }
    *out = dup_n(s, n);
    *out_len = n;
    JS_FreeCString(e->ctx, s);
    if (!*out) {
        *err = dup_str("out of memory");
        return -1;
    }
    return 0;
}

uint8_t *qjs_compile(qjs_engine *e, const char *src, size_t len, const char *file,
                     size_t *out_len, char **err) {
    enter(e);
    JSValue fn = JS_Eval(e->ctx, src, len, file,
                         JS_EVAL_TYPE_GLOBAL | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(fn)) {
        *err = take_exception(e->ctx);
        return NULL;
    }
    uint8_t *buf = JS_WriteObject(e->ctx, out_len, fn, JS_WRITE_OBJ_BYTECODE);
    JS_FreeValue(e->ctx, fn);
    if (!buf) *err = take_exception(e->ctx);
    return buf;
}

void qjs_free_buf(qjs_engine *e, uint8_t *buf) {
    js_free(e->ctx, buf);
}

int qjs_eval_bytecode(qjs_engine *e, const uint8_t *buf, size_t len, char **err) {
    enter(e);
    JSValue fn = JS_ReadObject(e->ctx, buf, len, JS_READ_OBJ_BYTECODE);
    if (JS_IsException(fn)) {
        *err = take_exception(e->ctx);
        return -1;
    }
    // JS_EvalFunction takes ownership of fn.
    JSValue v = JS_EvalFunction(e->ctx, fn);
    if (JS_IsException(v)) {
        *err = take_exception(e->ctx);
        return -1;
    }
    JS_FreeValue(e->ctx, v);
    return 0;
}

int qjs_pump(qjs_engine *e, char **err) {
    enter(e);
    int ran = 0;
    for (;;) {
        // Promise machinery turns a thrown interrupt into a rejection, so
        // a job chain that keeps catching it would never drain. Stop
        // between jobs instead.
        if (interrupted(e)) {
            *err = dup_str("interrupted");
            return -1;
        }
        JSContext *jctx;
        int rc = JS_ExecutePendingJob(e->rt, &jctx);
        if (rc == 0) return ran;
        if (rc < 0) {
            *err = take_exception(jctx);
            return -1;
        }
        ran++;
    }
}

// Calls with more arguments than this are rejected. The event loop passes
// at most three.
#define QJS_MAX_CALL_ARGS 8

int qjs_call(qjs_engine *e, const char *fn, const char *args_json, size_t len, char **err) {
    enter(e);
    JSContext *ctx = e->ctx;
    JSValue g = JS_GetGlobalObject(ctx);
    JSValue f = JS_GetPropertyStr(ctx, g, fn);
    JS_FreeValue(ctx, g);
    if (JS_IsException(f)) {
        *err = take_exception(ctx);
        return -1;
    }
    if (!JS_IsFunction(ctx, f)) {
        JS_FreeValue(ctx, f);
        *err = dup_str("not a function");
        return -1;
    }
    JSValue arr = JS_ParseJSON(ctx, args_json, len, "<args>");
    if (JS_IsException(arr)) {
        JS_FreeValue(ctx, f);
        *err = take_exception(ctx);
        return -1;
    }
    int64_t n = 0;
    if (!JS_IsArray(arr) || JS_GetLength(ctx, arr, &n) < 0 || n > QJS_MAX_CALL_ARGS) {
        JS_FreeValue(ctx, arr);
        JS_FreeValue(ctx, f);
        *err = dup_str("arguments must be a JSON array of at most 8 values");
        return -1;
    }
    JSValue argv[QJS_MAX_CALL_ARGS];
    for (int64_t i = 0; i < n; i++) {
        argv[i] = JS_GetPropertyUint32(ctx, arr, (uint32_t)i);
        if (JS_IsException(argv[i])) {
            for (int64_t j = 0; j < i; j++) JS_FreeValue(ctx, argv[j]);
            JS_FreeValue(ctx, arr);
            JS_FreeValue(ctx, f);
            *err = take_exception(ctx);
            return -1;
        }
    }
    JSValue r = JS_Call(ctx, f, JS_UNDEFINED, (int)n, argv);
    for (int64_t i = 0; i < n; i++) JS_FreeValue(ctx, argv[i]);
    JS_FreeValue(ctx, arr);
    JS_FreeValue(ctx, f);
    if (JS_IsException(r)) {
        *err = take_exception(ctx);
        return -1;
    }
    JS_FreeValue(ctx, r);
    return 0;
}

// Throws the same uncatchable error QuickJS raises for an interrupt.
static JSValue throw_interrupted(JSContext *ctx) {
    JS_ThrowInternalError(ctx, "interrupted");
    JSValue exc = JS_GetException(ctx);
    JS_SetUncatchableError(ctx, exc);
    return JS_Throw(ctx, exc);
}

static JSValue host_call(JSContext *ctx, JSValueConst this_val, int argc,
                         JSValueConst *argv, int magic) {
    (void)this_val;
    qjs_engine *e = JS_GetContextOpaque(ctx);
    // Once the engine is interrupted (a timeout, or a host function that
    // broke a limit), host calls fail with an error try/catch can't stop.
    // QuickJS only checks for interrupts every so many operations, and a
    // loop that keeps calling the host could otherwise catch each failure.
    if (interrupted(e)) return throw_interrupted(ctx);
    size_t n = 0;
    const char *arg = "";
    if (argc > 0 && !JS_IsUndefined(argv[0])) {
        arg = JS_ToCStringLen(ctx, &n, argv[0]);
        if (!arg) return JS_EXCEPTION;
    }
    char *res = NULL;
    size_t res_len = 0;
    int rc = goHostCall(e->handle, magic, (char *)arg, n, &res, &res_len);
    if (argc > 0 && !JS_IsUndefined(argv[0])) JS_FreeCString(ctx, arg);
    JSValue v;
    if (rc != 0 && interrupted(e)) {
        v = throw_interrupted(ctx);
    } else if (rc != 0) {
        v = JS_ThrowPlainError(ctx, "%s", res ? res : "host call failed");
    } else {
        v = JS_NewStringLen(ctx, res ? res : "", res_len);
    }
    free(res);
    return v;
}

int qjs_register_host(qjs_engine *e, const char *name, int32_t id, char **err) {
    JSValue fn = JS_NewCFunctionMagic(e->ctx, host_call, name, 1,
                                      JS_CFUNC_generic_magic, id);
    if (JS_IsException(fn)) {
        *err = take_exception(e->ctx);
        return -1;
    }
    JSValue g = JS_GetGlobalObject(e->ctx);
    int rc = JS_SetPropertyStr(e->ctx, g, name, fn); // takes fn
    JS_FreeValue(e->ctx, g);
    if (rc < 0) {
        *err = take_exception(e->ctx);
        return -1;
    }
    return 0;
}

int qjs_lock_global(qjs_engine *e, const char *name, char **err) {
    enter(e);
    JSContext *ctx = e->ctx;
    JSValue g = JS_GetGlobalObject(ctx);
    JSValue v = JS_GetPropertyStr(ctx, g, name);
    if (JS_IsException(v)) {
        JS_FreeValue(ctx, g);
        *err = take_exception(ctx);
        return -1;
    }
    // Enumerability stays as it is: a global function declaration is
    // already non-configurable, and changing it would throw.
    JSAtom atom = JS_NewAtom(ctx, name);
    int rc = JS_DefineProperty(ctx, g, atom, v, JS_UNDEFINED, JS_UNDEFINED,
                               JS_PROP_HAS_VALUE | JS_PROP_HAS_WRITABLE |
                               JS_PROP_HAS_CONFIGURABLE | JS_PROP_THROW);
    JS_FreeAtom(ctx, atom);
    JS_FreeValue(ctx, v);
    JS_FreeValue(ctx, g);
    if (rc < 0) {
        *err = take_exception(ctx);
        return -1;
    }
    return 0;
}

size_t qjs_memory_used(qjs_engine *e) {
    JSMemoryUsage m;
    JS_ComputeMemoryUsage(e->rt, &m);
    return (size_t)m.memory_used_size;
}

size_t qjs_heap_size(qjs_engine *e) {
    JSMemoryUsage m;
    JS_ComputeMemoryUsage(e->rt, &m);
    return (size_t)m.malloc_size;
}

void qjs_run_gc(qjs_engine *e) {
    JS_RunGC(e->rt);
}
