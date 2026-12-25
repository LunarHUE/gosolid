// Core host shim and primordial capture shared across prelude scripts via
// globalThis.__qjsPrelude, which lockdown.js deletes before the bundle runs.
(() => {
  "use strict";
  const g = globalThis;

  // Capture builtins before any bundle code runs.
  const { stringify, parse } = JSON;
  const {
    assign,
    create,
    defineProperty,
    defineProperties,
    freeze,
    getOwnPropertyDescriptor,
    getOwnPropertyNames,
    getOwnPropertySymbols,
    getPrototypeOf,
    is: objectIs,
    keys: objectKeys,
    setPrototypeOf,
  } = Object;
  const { min, max, floor, trunc, abs } = Math;
  const { apply, construct, ownKeys } = Reflect;
  const { isArray } = Array;
  const { isNaN: numberIsNaN, isFinite: numberIsFinite, isInteger: numberIsInteger } = Number;
  const { fromCharCode, fromCodePoint } = String;

  const SafeArray = Array;
  const SafeMap = Map;
  const SafeSet = Set;
  const SafeWeakMap = WeakMap;
  const SafeWeakRef = WeakRef;
  const SafePromise = Promise;
  const SafeError = Error;
  const SafeTypeError = TypeError;
  const SafeRangeError = RangeError;
  const SafeSyntaxError = SyntaxError;
  const SafeReferenceError = ReferenceError;
  const SafeURIError = URIError;
  const SafeEvalError = EvalError;
  const SafeDOMException = DOMException;
  const SafeString = String;
  const SafeNumber = Number;
  const SafeBoolean = Boolean;
  const SafeDate = Date;
  const SafeRegExp = RegExp;
  const SafeSymbol = Symbol;
  const SafeArrayBuffer = ArrayBuffer;
  const SafeDataView = DataView;
  const SafeUint8Array = Uint8Array;
  const SafeInt8Array = Int8Array;
  const SafeUint8ClampedArray = Uint8ClampedArray;
  const SafeInt16Array = Int16Array;
  const SafeUint16Array = Uint16Array;
  const SafeInt32Array = Int32Array;
  const SafeUint32Array = Uint32Array;
  const SafeFloat32Array = Float32Array;
  const SafeFloat64Array = Float64Array;
  const SafeBigInt64Array = BigInt64Array;
  const SafeBigUint64Array = BigUint64Array;

  const promiseResolve = Promise.resolve;
  const promiseReject = Promise.reject;
  const arrayBufferIsView = ArrayBuffer.isView;
  const arrayBufferSlice = ArrayBuffer.prototype.slice;
  const arrayBufferTransfer = ArrayBuffer.prototype.transfer;
  const uint8SetFromBase64 = Uint8Array.prototype.setFromBase64;
  const uint8ToBase64 = Uint8Array.prototype.toBase64;
  const uint8FromBase64 = Uint8Array.fromBase64;
  const arrayPush = Array.prototype.push;
  const arraySlice = Array.prototype.slice;
  const arrayJoin = Array.prototype.join;
  const arraySort = Array.prototype.sort;
  const stringToWellFormed = String.prototype.toWellFormed;
  const stringSlice = String.prototype.slice;
  const stringToLowerCase = String.prototype.toLowerCase;
  const stringTrim = String.prototype.trim;
  const stringReplace = String.prototype.replace;
  const stringSplit = String.prototype.split;
  const stringCharCodeAt = String.prototype.charCodeAt;
  const stringCodePointAt = String.prototype.codePointAt;
  const stringStartsWith = String.prototype.startsWith;
  const stringIndexOf = String.prototype.indexOf;
  const stringLastIndexOf = String.prototype.lastIndexOf;
  const stringPadStart = String.prototype.padStart;
  const mapGet = Map.prototype.get;
  const mapSet = Map.prototype.set;
  const mapHas = Map.prototype.has;
  const mapDelete = Map.prototype.delete;
  const mapForEach = Map.prototype.forEach;
  const setAdd = Set.prototype.add;
  const setHas = Set.prototype.has;
  const setDelete = Set.prototype.delete;
  const setForEach = Set.prototype.forEach;
  const weakRefDeref = WeakRef.prototype.deref;
  const typedArrayProto = getPrototypeOf(Uint8Array.prototype);
  const typedArrayBufferGet = getOwnPropertyDescriptor(typedArrayProto, "buffer").get;
  const typedArrayByteOffsetGet = getOwnPropertyDescriptor(typedArrayProto, "byteOffset").get;
  const typedArrayByteLengthGet = getOwnPropertyDescriptor(typedArrayProto, "byteLength").get;
  const dataViewBufferGet = getOwnPropertyDescriptor(DataView.prototype, "buffer").get;
  const dataViewByteOffsetGet = getOwnPropertyDescriptor(DataView.prototype, "byteOffset").get;
  const dataViewByteLengthGet = getOwnPropertyDescriptor(DataView.prototype, "byteLength").get;
  const arrayBufferByteLengthGet = getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength").get;
  const dateGetTime = Date.prototype.getTime;
  const regExpSourceGet = getOwnPropertyDescriptor(RegExp.prototype, "source").get;
  const regExpFlagsGet = getOwnPropertyDescriptor(RegExp.prototype, "flags").get;

  // Hard lock for GoSolid host internals: non-writable, non-configurable, non-enumerable.
  const define = (name, value) =>
    defineProperty(g, name, { value, writable: false, enumerable: false, configurable: false });

  // Silent-setter lock for standard Web Platform globals: cannot be replaced or
  // deleted, yet unconditional `globalThis.URL = polyfill` in strict-mode
  // third-party bundles won't crash at boot.
  const defineWeb = (name, value) =>
    defineProperty(g, name, {
      get() {
        return value;
      },
      set() {},
      enumerable: false,
      configurable: false,
    });

  const raw = create(null);
  const hostNames = ["Write", "Done", "Fetch", "Timer", "ClearTimer", "Log", "Random", "Digest", "DomainToASCII", "Ext", "InRender", "Now", "SameClass"];
  for (let i = 0; i < hostNames.length; i++) {
    const k = hostNames[i];
    raw[k] = g["__qjs" + k];
    delete g["__qjs" + k];
  }

  let seq = 0;
  let pending = new SafeMap();
  let timers = new SafeMap();
  let runningIntervals = new SafeMap();
  const resetHooks = [];
  const sealedClasses = [];
  // Objects lockdown.js freezes, such as crypto.subtle, which extension
  // preludes may still add methods to.
  const lateFrozen = [];

  const onReset = (fn) => {
    apply(arrayPush, resetHooks, [fn]);
  };
  const registerClass = (ctor, extraTame) => {
    apply(arrayPush, sealedClasses, [[ctor, extraTame]]);
  };

  // Go calls this before it returns the engine to the pool.
  define("__hostReset", () => {
    pending = new SafeMap();
    timers = new SafeMap();
    runningIntervals = new SafeMap();
    for (let i = 0; i < resetHooks.length; i++) {
      resetHooks[i]();
    }
  });

  const show = (x) => {
    if (typeof x === "string") return x;
    if (x instanceof SafeError) return x.stack ? `${x.message}\n${x.stack}` : SafeString(x);
    try {
      const s = stringify(x);
      return s === undefined ? SafeString(x) : s;
    } catch {
      return SafeString(x);
    }
  };

  // <, >, &, U+2028 and U+2029 only ever appear inside JSON strings, where
  // a \uXXXX escape means the same thing. Escaped, the text can't close a
  // <script> element or break a JS string literal.
  const unsafe = /[<>&\u2028\u2029]/g;
  const esc = (c) => "\\u" + apply(stringPadStart, apply(stringCharCodeAt, c, [0]).toString(16), [4, "0"]);
  define("__safeJSON", (value) => {
    const s = stringify(value);
    return s === undefined ? s : apply(stringReplace, s, [unsafe, esc]);
  });

  define("__hostWrite", (chunk) => {
    raw.Write(SafeString(chunk));
  });
  // Go's DiagnoseRenderError looks for the name, which show leaves out.
  const showFailure = (x) => {
    const text = show(x);
    const name = "ReferenceError: ";
    return x instanceof SafeReferenceError && !apply(stringStartsWith, text, [name]) ? name + text : text;
  };
  // Only undefined means success. QuickJS throws null when it has no memory
  // left for an Error, so null is a failure.
  define("__hostDone", (error) => {
    raw.Done(stringify(error === undefined ? null : error === null ? "null (out of memory, or the render threw it)" : showFailure(error)));
  });

  // A failed fetch rejects with an Error whose message and code are one of
  // the safe codes Go sends (not_found, forbidden, timeout, loader_failed).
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
        throw new SafeTypeError("__goFetch: view must be a view index");
      }
      arg = stringify({ id, view, key: SafeString(key) });
      raw.Fetch(arg);
    } catch (e) {
      failed = true;
      refused = arg === undefined ? e : failure(e.message);
    }
    return new SafePromise((resolve, reject) => {
      if (failed) reject(refused);
      else apply(mapSet, pending, [id, [resolve, reject]]);
    });
  });

  // A pending entry is [resolve, reject] for __goFetch, or [resolve,
  // reject, decode, toError] for an extension's async host call.
  define("__hostSettle", (id, ok, payload) => {
    const p = apply(mapGet, pending, [id]);
    if (!p) return;
    apply(mapDelete, pending, [id]);
    if (!ok) {
      p[1](p[3] ? p[3](payload) : failure(payload));
      return;
    }
    let value;
    try {
      value = p[2] ? p[2](payload) : parse(payload);
    } catch (e) {
      p[1](e);
      return;
    }
    p[0](value);
  });

  const maxDelay = 2 ** 31 - 1;
  const scheduleTimer = (fn, ms, args, repeat) => {
    if (typeof fn !== "function") throw new SafeTypeError("timer callback must be a function");
    const id = ++seq;
    // NaN, negatives and non-numbers fire as soon as possible.
    const delay = +ms > 0 ? min(+ms, maxDelay) : 0;
    // Go throws here once the render hits its timer limit. At module boot
    // (outside a render) Go logs a warning and returns "noop".
    const res = raw.Timer(stringify({ id, ms: delay }));
    if (res !== "noop") {
      apply(mapSet, timers, [id, { fn, args, interval: repeat ? delay : -1, cleared: false }]);
    }
    return id;
  };
  const clearTimer = (id) => {
    const entry = apply(mapGet, timers, [id]);
    if (entry) {
      entry.cleared = true;
      apply(mapDelete, timers, [id]);
      raw.ClearTimer(SafeString(id));
      return;
    }
    const active = apply(mapGet, runningIntervals, [id]);
    if (active) {
      active.cleared = true;
      apply(mapDelete, runningIntervals, [id]);
    }
  };

  define("setTimeout", function setTimeout(fn, ms) {
    const args = arguments.length > 2 ? apply(arraySlice, arguments, [2]) : [];
    return scheduleTimer(fn, ms, args, false);
  });
  define("setImmediate", function setImmediate(fn) {
    const args = arguments.length > 1 ? apply(arraySlice, arguments, [1]) : [];
    return scheduleTimer(fn, 0, args, false);
  });
  define("setInterval", function setInterval(fn, ms) {
    const args = arguments.length > 2 ? apply(arraySlice, arguments, [2]) : [];
    return scheduleTimer(fn, ms, args, true);
  });
  define("clearTimeout", clearTimer);
  define("clearImmediate", clearTimer);
  define("clearInterval", clearTimer);

  define("__hostFire", (id) => {
    const t = apply(mapGet, timers, [id]);
    if (!t) return;
    apply(mapDelete, timers, [id]);
    if (t.interval >= 0) apply(mapSet, runningIntervals, [id, t]);
    try {
      apply(t.fn, undefined, t.args);
    } finally {
      if (t.interval >= 0) apply(mapDelete, runningIntervals, [id]);
    }
    if (t.interval >= 0 && !t.cleared) {
      const res = raw.Timer(stringify({ id, ms: t.interval }));
      if (res !== "noop") {
        apply(mapSet, timers, [id, t]);
      }
    }
  });

  const formatArgs = (args) => {
    const parts = [];
    for (let i = 0; i < args.length; i++) {
      apply(arrayPush, parts, [show(args[i])]);
    }
    return apply(arrayJoin, parts, [" "]);
  };
  const logWith = (level) =>
    function log() {
      raw.Log(stringify({ level, msg: formatArgs(arguments) }));
    };
  const noop = () => {};
  const consoleObj = freeze({
    log: logWith("info"),
    debug: logWith("debug"),
    info: logWith("info"),
    warn: logWith("warn"),
    error: logWith("error"),
    dir: logWith("info"),
    table: logWith("info"),
    trace: function trace() {
      const msg = formatArgs(arguments);
      const stack = new SafeError().stack || "";
      raw.Log(stringify({ level: "debug", msg: msg ? `${msg}\n${stack}` : stack }));
    },
    group: function group() {
      if (arguments.length > 0) raw.Log(stringify({ level: "info", msg: formatArgs(arguments) }));
    },
    groupCollapsed: function groupCollapsed() {
      if (arguments.length > 0) raw.Log(stringify({ level: "info", msg: formatArgs(arguments) }));
    },
    groupEnd: noop,
    assert: function assert(cond) {
      if (cond) return;
      const rest = arguments.length > 1 ? apply(arraySlice, arguments, [1]) : [];
      const msg = rest.length > 0 ? "Assertion failed: " + formatArgs(rest) : "Assertion failed";
      raw.Log(stringify({ level: "error", msg }));
    },
    time: noop,
    timeLog: noop,
    timeEnd: noop,
    count: noop,
    countReset: noop,
    clear: noop,
  });
  define("console", consoleObj);
  defineWeb("reportError", (err) => {
    consoleObj.error(err);
  });

  // Expose internal primordials and helpers to the remaining prelude scripts.
  // lockdown.js deletes globalThis.__qjsPrelude before any bundle code runs.
  g.__qjsPrelude = {
    raw,
    define,
    defineWeb,
    onReset,
    registerClass,
    sealedClasses,
    lateFrozen,
    freezeAtLockdown: (obj) => {
      apply(arrayPush, lateFrozen, [obj]);
    },
    nextId: () => ++seq,
    track: (id, entry) => {
      apply(mapSet, pending, [id, entry]);
    },
    scheduleOnce: (fn, ms) => scheduleTimer(fn, ms, [], false),
    clearTimer,
    consoleObj,
    // Primordials
    stringify,
    parse,
    assign,
    create,
    defineProperty,
    defineProperties,
    freeze,
    getOwnPropertyDescriptor,
    getOwnPropertyNames,
    getOwnPropertySymbols,
    getPrototypeOf,
    objectIs,
    objectKeys,
    setPrototypeOf,
    min,
    max,
    floor,
    trunc,
    abs,
    apply,
    construct,
    ownKeys,
    isArray,
    numberIsNaN,
    numberIsFinite,
    numberIsInteger,
    fromCharCode,
    fromCodePoint,
    SafeArray,
    SafeMap,
    SafeSet,
    SafeWeakMap,
    SafeWeakRef,
    SafePromise,
    SafeError,
    SafeTypeError,
    SafeRangeError,
    SafeSyntaxError,
    SafeReferenceError,
    SafeURIError,
    SafeEvalError,
    SafeDOMException,
    SafeString,
    SafeNumber,
    SafeBoolean,
    SafeDate,
    SafeRegExp,
    SafeSymbol,
    SafeArrayBuffer,
    SafeDataView,
    SafeUint8Array,
    SafeInt8Array,
    SafeUint8ClampedArray,
    SafeInt16Array,
    SafeUint16Array,
    SafeInt32Array,
    SafeUint32Array,
    SafeFloat32Array,
    SafeFloat64Array,
    SafeBigInt64Array,
    SafeBigUint64Array,
    promiseResolve,
    promiseReject,
    arrayBufferIsView,
    arrayBufferSlice,
    arrayBufferTransfer,
    uint8SetFromBase64,
    uint8ToBase64,
    uint8FromBase64,
    arrayPush,
    arraySlice,
    arrayJoin,
    arraySort,
    stringToWellFormed,
    stringSlice,
    stringToLowerCase,
    stringTrim,
    stringReplace,
    stringSplit,
    stringCharCodeAt,
    stringCodePointAt,
    stringStartsWith,
    stringIndexOf,
    stringLastIndexOf,
    stringPadStart,
    mapGet,
    mapSet,
    mapHas,
    mapDelete,
    mapForEach,
    setAdd,
    setHas,
    setDelete,
    setForEach,
    weakRefDeref,
    typedArrayProto,
    typedArrayBufferGet,
    typedArrayByteOffsetGet,
    typedArrayByteLengthGet,
    dataViewBufferGet,
    dataViewByteOffsetGet,
    dataViewByteLengthGet,
    arrayBufferByteLengthGet,
    dateGetTime,
    regExpSourceGet,
    regExpFlagsGet,
    toStringTag: SafeSymbol.toStringTag,
    iteratorSym: SafeSymbol.iterator,
  };
})();
