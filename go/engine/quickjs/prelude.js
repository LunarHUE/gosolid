// Host shim each engine runs before the server bundle.
//
// The Go side registers raw host functions named __qjs*. Each takes one
// string argument (JSON where it needs structure). This shim captures them,
// deletes them from globalThis and builds the globals a server bundle
// expects from them:
//
//   __hostWrite(chunk)        write an HTML chunk to the response
//   __hostDone(error?)        end the render, with an error on failure
//   __goFetch(name, input)    run a Go capability; returns a Promise
//   __safeJSON(value)         JSON.stringify, safe to put inside <script>
//   setTimeout, clearTimeout, setImmediate, clearImmediate, console
//
// The Go event loop calls back through __hostSettle, __hostFire and
// __hostReset.
//
// Last, it freezes the core prototypes, so a render can't change them for
// the renders that reuse this engine.
(() => {
  "use strict";
  const g = globalThis;
  const raw = {};
  for (const k of ["Write", "Done", "Fetch", "Timer", "ClearTimer", "Log"]) {
    raw[k] = g["__qjs" + k];
    delete g["__qjs" + k];
  }

  let seq = 0;
  let pending = new Map();
  let timers = new Map();

  // Go calls this before it returns the engine to the pool.
  g.__hostReset = () => {
    pending = new Map();
    timers = new Map();
  };

  const show = (x) => {
    if (typeof x === "string") return x;
    if (x instanceof Error) return x.stack ? `${x.message}\n${x.stack}` : String(x);
    try {
      return JSON.stringify(x);
    } catch {
      return String(x);
    }
  };

  // <, >, &, U+2028 and U+2029 only ever appear inside JSON strings, where
  // a \uXXXX escape means the same thing. Escaped, the text can't close a
  // <script> element or break a JS string literal.
  const unsafe = /[<>&\u2028\u2029]/g;
  const esc = (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0");
  g.__safeJSON = (value) => {
    const s = JSON.stringify(value);
    return s === undefined ? s : s.replace(unsafe, esc);
  };

  g.__hostWrite = (chunk) => {
    raw.Write(String(chunk));
  };
  g.__hostDone = (error) => {
    raw.Done(JSON.stringify(error === undefined || error === null ? null : show(error)));
  };

  // A failed fetch rejects with an Error whose message and code are one of
  // the safe codes Go sends (not_found, forbidden, timeout, loader_failed).
  // The Go error itself stays on the server.
  const failure = (code) => Object.assign(new Error(code), { code });

  g.__goFetch = (name, input) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      let arg;
      try {
        arg = JSON.stringify({ id, name: String(name), input });
      } catch (e) {
        reject(e);
        return;
      }
      pending.set(id, [resolve, reject]);
      try {
        raw.Fetch(arg);
      } catch (e) {
        // Go refused the call (e.g. the capability isn't allowed here).
        pending.delete(id);
        reject(failure(e.message));
      }
    });

  g.__hostSettle = (id, ok, payload) => {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p[0](JSON.parse(payload));
    else p[1](failure(payload));
  };

  const maxDelay = 2 ** 31 - 1;
  const schedule = (fn, ms, args) => {
    if (typeof fn !== "function") throw new TypeError("timer callback must be a function");
    const id = ++seq;
    // NaN, negatives and non-numbers fire as soon as possible.
    const delay = +ms > 0 ? Math.min(+ms, maxDelay) : 0;
    // Go throws here once the render hits its timer limit.
    raw.Timer(JSON.stringify({ id, ms: delay }));
    timers.set(id, [fn, args]);
    return id;
  };
  g.setTimeout = (fn, ms, ...args) => schedule(fn, ms, args);
  g.setImmediate = (fn, ...args) => schedule(fn, 0, args);
  g.clearTimeout = g.clearImmediate = (id) => {
    if (timers.delete(id)) raw.ClearTimer(String(id));
  };
  g.__hostFire = (id) => {
    const t = timers.get(id);
    if (!t) return;
    timers.delete(id);
    t[0](...t[1]);
  };

  const log =
    (level) =>
    (...a) =>
      raw.Log(JSON.stringify({ level, msg: a.map(show).join(" ") }));
  g.console = {
    log: log("info"),
    debug: log("debug"),
    info: log("info"),
    warn: log("warn"),
    error: log("error"),
  };

  if (typeof g.queueMicrotask !== "function") {
    g.queueMicrotask = (fn) => void Promise.resolve().then(fn);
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
    for (const k of keys === "*" ? Reflect.ownKeys(proto) : keys) {
      const d = Object.getOwnPropertyDescriptor(proto, k);
      if (!d || !("value" in d) || !d.writable || !d.configurable) continue;
      const value = d.value;
      Object.defineProperty(proto, k, {
        get() {
          return value;
        },
        set(v) {
          if (this === proto) {
            throw new TypeError(`Cannot assign to read only property '${String(k)}' of a frozen prototype`);
          }
          Object.defineProperty(this, k, { value: v, writable: true, enumerable: true, configurable: true });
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
    [String.prototype, common],
    [Number.prototype, common],
    [Boolean.prototype, common],
    [RegExp.prototype, common],
  ];
  for (const [proto, keys] of intrinsics) {
    tame(proto, keys);
    Object.freeze(proto);
  }
})();
