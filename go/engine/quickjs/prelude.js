// Host shim each engine runs before the server bundle.
//
// The Go side registers raw host functions named __qjs*. Each takes one
// string argument (JSON where it needs structure). This shim captures them,
// deletes them from globalThis and builds the globals a server bundle
// expects from them:
//
//   __hostWrite(chunk)        write an HTML chunk to the response
//   __hostDone(error?)        end the render, with an error on failure
//   __goFetch(view, key)      load the data views[view]'s route declares
//                             under key; Go picks the capability and
//                             input. Returns a Promise
//   __safeJSON(value)         JSON.stringify, safe to put inside <script>
//   setTimeout, clearTimeout, setImmediate, clearImmediate, console
//
// The Go event loop calls back through __hostSettle, __hostFire and
// __hostReset. All of these globals are read-only and non-configurable,
// and console is frozen, so a render can't swap them out for the renders
// that reuse this engine. The shim also keeps its own copies of the
// builtins it calls (JSON.stringify, Map and so on).
//
// Last, it freezes the core prototypes, Map.prototype included since the
// shim's bookkeeping uses Map methods.
(() => {
  "use strict";
  const g = globalThis;

  // Captured before the bundle runs. A render can replace JSON.stringify or
  // Object.assign on the shared globals, but the shim keeps the originals.
  const { stringify, parse } = JSON;
  const { assign, defineProperty, freeze, getOwnPropertyDescriptor } = Object;
  const { min } = Math;
  const { apply, ownKeys } = Reflect;
  const SafeMap = Map;
  const SafePromise = Promise;
  const SafeError = Error;
  const SafeString = String;
  const promiseResolve = Promise.resolve;

  // Host globals can't be reassigned, deleted or enumerated.
  const define = (name, value) =>
    defineProperty(g, name, { value, writable: false, enumerable: false, configurable: false });

  const raw = {};
  for (const k of ["Write", "Done", "Fetch", "Timer", "ClearTimer", "Log"]) {
    raw[k] = g["__qjs" + k];
    delete g["__qjs" + k];
  }

  let seq = 0;
  let pending = new SafeMap();
  let timers = new SafeMap();

  // Go calls this before it returns the engine to the pool.
  define("__hostReset", () => {
    pending = new SafeMap();
    timers = new SafeMap();
  });

  const show = (x) => {
    if (typeof x === "string") return x;
    if (x instanceof SafeError) return x.stack ? `${x.message}\n${x.stack}` : SafeString(x);
    try {
      return stringify(x);
    } catch {
      return SafeString(x);
    }
  };

  // <, >, &, U+2028 and U+2029 only ever appear inside JSON strings, where
  // a \uXXXX escape means the same thing. Escaped, the text can't close a
  // <script> element or break a JS string literal.
  const unsafe = /[<>&\u2028\u2029]/g;
  const esc = (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
  define("__safeJSON", (value) => {
    const s = stringify(value);
    return s === undefined ? s : s.replace(unsafe, esc);
  });

  define("__hostWrite", (chunk) => {
    raw.Write(SafeString(chunk));
  });
  define("__hostDone", (error) => {
    raw.Done(stringify(error === undefined || error === null ? null : show(error)));
  });

  // A failed fetch rejects with an Error whose message and code are one of
  // the safe codes Go sends (not_found, forbidden, timeout, loader_failed).
  // The Go error itself stays on the server.
  const failure = (code) => assign(new SafeError(code), { code });

  // The host call happens outside the Promise executor: an executor turns
  // anything it throws into a rejection, even the error that ends an
  // interrupted render.
  define("__goFetch", (view, key) => {
    const id = ++seq;
    let arg;
    let failed = false;
    let refused;
    try {
      if (typeof view !== "number" || !(view >= 0 && view % 1 === 0)) {
        throw new TypeError("__goFetch: view must be a view index");
      }
      arg = stringify({ id, view, key: SafeString(key) });
      raw.Fetch(arg);
    } catch (e) {
      // A bad view index, or Go refused the call (e.g. over the fetch
      // limit).
      failed = true;
      refused = arg === undefined ? e : failure(e.message);
    }
    return new SafePromise((resolve, reject) => {
      if (failed) reject(refused);
      else pending.set(id, [resolve, reject]);
    });
  });

  define("__hostSettle", (id, ok, payload) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p[0](parse(payload));
    else p[1](failure(payload));
  });

  const maxDelay = 2 ** 31 - 1;
  const schedule = (fn, ms, args) => {
    if (typeof fn !== "function") throw new TypeError("timer callback must be a function");
    const id = ++seq;
    // NaN, negatives and non-numbers fire as soon as possible.
    const delay = +ms > 0 ? min(+ms, maxDelay) : 0;
    // Go throws here once the render hits its timer limit.
    raw.Timer(stringify({ id, ms: delay }));
    timers.set(id, [fn, args]);
    return id;
  };
  const clear = (id) => {
    if (timers.delete(id)) raw.ClearTimer(SafeString(id));
  };
  define("setTimeout", (fn, ms, ...args) => schedule(fn, ms, args));
  define("setImmediate", (fn, ...args) => schedule(fn, 0, args));
  define("clearTimeout", clear);
  define("clearImmediate", clear);
  define("__hostFire", (id) => {
    const t = timers.get(id);
    if (!t) return;
    timers.delete(id);
    // Spreading the arguments would go through the array iterator, which
    // isn't frozen.
    apply(t[0], undefined, t[1]);
  });

  const log =
    (level) =>
    (...a) =>
      raw.Log(stringify({ level, msg: a.map(show).join(" ") }));
  define(
    "console",
    freeze({
      log: log("info"),
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
    }),
  );

  if (typeof g.queueMicrotask !== "function") {
    define("queueMicrotask", (fn) => void apply(promiseResolve, SafePromise, []).then(fn));
  }

  // A frozen prototype makes its data properties read-only for every
  // object that inherits them, so `this.name = "NotFound"` in an Error
  // subclass, or `counts["constructor"] = 1` on a plain object, would
  // throw. For the properties code commonly shadows, swap the value for an
  // accessor: reads return the original, and a write through an
  // inheriting object defines an own property on that object instead. A
  // write to the prototype itself still throws. Hot methods such as push
  // and call stay plain values, since every read of an accessor is a call.
  const tame = (proto, keys) => {
    for (const k of keys === "*" ? ownKeys(proto) : keys) {
      const d = getOwnPropertyDescriptor(proto, k);
      if (!d || !("value" in d) || !d.writable || !d.configurable) continue;
      const value = d.value;
      defineProperty(proto, k, {
        get() {
          return value;
        },
        set(v) {
          if (this === proto) {
            throw new TypeError(`Cannot assign to read only property '${String(k)}' of a frozen prototype`);
          }
          defineProperty(this, k, { value: v, writable: true, enumerable: true, configurable: true });
        },
        enumerable: d.enumerable,
        configurable: false,
      });
    }
  };
  const common = ["constructor", "toString", "valueOf"];
  const intrinsics = [
    [Object.prototype, "*"],
    [Array.prototype, ["constructor", "toString"]],
    [Function.prototype, ["constructor", "toString", "bind"]],
    [Error.prototype, ["constructor", "toString", "message", "name"]],
    [Promise.prototype, ["constructor"]],
    // Every method: code such as Solid's serializer wraps set on one Map
    // instance to count its entries.
    [Map.prototype, "*"],
    [String.prototype, common],
    [Number.prototype, common],
    [Boolean.prototype, common],
    [RegExp.prototype, common],
  ];
  for (const [proto, keys] of intrinsics) {
    tame(proto, keys);
    freeze(proto);
  }
})();
