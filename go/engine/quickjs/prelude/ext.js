// Host objects for quickjs.Extension preludes. Go wraps each extension's
// prelude as (function (host) { ... })(__qjsPrelude.extHost(name)), so
// every prelude gets a host bound to its own extension's methods. The
// factory goes away with __qjsPrelude in lockdown.js.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    raw,
    define,
    freeze,
    stringify,
    parse,
    apply,
    nextId,
    track,
    bufferBytes,
    uint8ToBase64,
    uint8FromBase64,
    SafePromise,
    SafeError,
    SafeTypeError,
    SafeString,
    SafeUint8Array,
    stringIndexOf,
  } = P;

  const methodName = (method) => {
    if (typeof method !== "string" || method === "" || apply(stringIndexOf, method, ["\n"]) !== -1) {
      throw new SafeTypeError("host: method name must be a non-empty string without newlines");
    }
    return method;
  };

  const jsonPayload = (arg) => {
    const s = stringify(arg);
    return s === undefined ? "null" : s;
  };

  // Strings go as UTF-8 text ("t"), bytes as base64 ("b").
  const rawPayload = (data) => {
    if (typeof data === "string") return { mode: "t", payload: data };
    const bytes = bufferBytes(data);
    if (bytes === null) {
      throw new SafeTypeError("host: raw data must be a string, ArrayBuffer or ArrayBufferView");
    }
    return { mode: "b", payload: apply(uint8ToBase64, bytes, []) };
  };

  const fromBase64 = (s) => apply(uint8FromBase64, SafeUint8Array, [s]);
  const toError = (msg) => new SafeError(msg);

  const send = (mode, id, key, payload) => raw.Ext(mode + " " + SafeString(id) + " " + key + "\n" + payload);

  // The host call happens outside the Promise executor, as in __goFetch,
  // so the error that ends an interrupted render isn't turned into a
  // rejection.
  const callAsync = (key, encode, arg, decode) => {
    const id = nextId();
    let failed = false;
    let refused;
    try {
      const { mode, payload } = encode(arg);
      send("a" + mode, id, key, payload);
    } catch (e) {
      failed = true;
      refused = e;
    }
    return new SafePromise((resolve, reject) => {
      if (failed) reject(refused);
      else track(id, [resolve, reject, decode, toError]);
    });
  };

  const json = (arg) => ({ mode: "j", payload: jsonPayload(arg) });

  P.extHost = (name) => {
    const prefix = name + ".";
    return freeze({
      callSync(method, arg) {
        return parse(send("sj", 0, prefix + methodName(method), jsonPayload(arg)));
      },
      call(method, arg) {
        return callAsync(prefix + methodName(method), json, arg, parse);
      },
      callSyncRaw(method, data) {
        const { mode, payload } = rawPayload(data);
        return fromBase64(send("s" + mode, 0, prefix + methodName(method), payload));
      },
      callRaw(method, data) {
        return callAsync(prefix + methodName(method), rawPayload, data, fromBase64);
      },
      defineGlobal(global, value) {
        if (typeof global !== "string" || global === "") {
          throw new SafeTypeError("host.defineGlobal: name must be a non-empty string");
        }
        if (value !== null && (typeof value === "object" || typeof value === "function")) freeze(value);
        define(global, value);
      },
    });
  };
})();
