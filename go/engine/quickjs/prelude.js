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
    timers.set(id, [fn, args]);
    // NaN, negatives and non-numbers fire as soon as possible.
    const delay = +ms > 0 ? Math.min(+ms, maxDelay) : 0;
    raw.Timer(JSON.stringify({ id, ms: delay }));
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
})();
