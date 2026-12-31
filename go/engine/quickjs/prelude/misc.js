// structuredClone, frozen performance (timed by clock.js), locks for quickjs-ng native globals,
// and Intl-delegating toLocale*String / localeCompare hooks.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    raw,
    defineWeb,
    defineProperty,
    freeze,
    stringify,
    apply,
    objectKeys,
    isArray,
    arrayPush,
    arrayBufferIsView,
    arrayBufferSlice,
    arrayBufferTransfer,
    getOwnPropertyDescriptor,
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
    mapGet,
    mapSet,
    mapForEach,
    setAdd,
    setHas,
    setForEach,
    promiseResolve,
    SafePromise,
    SafeMap,
    SafeSet,
    SafeString,
    SafeNumber,
    SafeBoolean,
    SafeDate,
    SafeRegExp,
    SafeError,
    SafeTypeError,
    SafeRangeError,
    SafeSyntaxError,
    SafeReferenceError,
    SafeURIError,
    SafeEvalError,
    SafeDOMException,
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
    toStringTag,
    iteratorSym,
    sealedClasses,
  } = P;
  const { hasOwn } = Object;

  // --- structuredClone ---
  const typedArrayCtors = [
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
  ];
  const findTypedArrayCtor = (v) => {
    for (let i = 0; i < typedArrayCtors.length; i++) {
      if (v instanceof typedArrayCtors[i]) return typedArrayCtors[i];
    }
    return null;
  };
  const errorCtors = [
    SafeTypeError,
    SafeRangeError,
    SafeSyntaxError,
    SafeReferenceError,
    SafeURIError,
    SafeEvalError,
    SafeError,
  ];
  const findErrorCtor = (v) => {
    for (let i = 0; i < errorCtors.length; i++) {
      if (v instanceof errorCtors[i]) return errorCtors[i];
    }
    return null;
  };

  const dataCloneError = (msg) => new SafeDOMException(msg, "DataCloneError");

  // Objects to compare internal classes with. QuickJS gives instances of
  // Iterator subclasses their own class, though they hold no internal state.
  const plainObject = {};
  const plainIterator = new (class extends Iterator {})();
  const plainProxy = new Proxy({}, {});
  const isOrdinary = (v) => raw.SameClass(v, plainObject) || raw.SameClass(v, plainIterator);

  // The prelude's own Web classes (URL, EventTarget, ...) are ordinary objects
  // to QuickJS, but platform objects in a browser, as are their subclasses.
  const isPlatformObject = (v) => {
    for (let i = 0; i < sealedClasses.length; i++) {
      if (v instanceof sealedClasses[i][0]) return true;
    }
    return false;
  };

  const structuredClone = (value, options = undefined) => {
    const transferSet = new SafeSet();
    const transferList = [];
    if (options !== undefined && options !== null) {
      if (typeof options !== "object") {
        throw new SafeTypeError("structuredClone: options must be an object");
      }
      if (options.transfer !== undefined) {
        const t = options.transfer;
        if (t === null || typeof t[iteratorSym] !== "function") {
          throw new SafeTypeError("structuredClone: transfer must be an iterable");
        }
        const iter = t[iteratorSym]();
        while (true) {
          const step = iter.next();
          if (step.done) break;
          const item = step.value;
          if (!(item instanceof SafeArrayBuffer)) {
            throw dataCloneError("structuredClone: transfer list may only contain ArrayBuffer instances");
          }
          if (apply(setHas, transferSet, [item])) {
            throw dataCloneError("structuredClone: duplicate ArrayBuffer in transfer list");
          }
          apply(setAdd, transferSet, [item]);
          apply(arrayPush, transferList, [item]);
        }
      }
    }

    const seen = new SafeMap();

    const cloneBuffer = (buf) => {
      const existing = apply(mapGet, seen, [buf]);
      if (existing !== undefined) return existing;
      if (apply(setHas, transferSet, [buf])) {
        const moved = apply(arrayBufferTransfer, buf, []);
        apply(mapSet, seen, [buf, moved]);
        return moved;
      }
      const len = apply(arrayBufferByteLengthGet, buf, []);
      const copy = apply(arrayBufferSlice, buf, [0, len]);
      apply(mapSet, seen, [buf, copy]);
      return copy;
    };

    // Copies own enumerable string-keyed properties, leaving out any that an
    // earlier getter deleted.
    const copyOwn = (v, out) => {
      const ks = objectKeys(v);
      for (let i = 0; i < ks.length; i++) {
        const k = ks[i];
        if (!hasOwn(v, k)) continue;
        const value = clone(v[k]);
        defineProperty(out, k, { value, writable: true, enumerable: true, configurable: true });
      }
      return out;
    };

    const clone = (v) => {
      if (v === null || v === undefined) return v;
      const t = typeof v;
      if (t === "boolean" || t === "number" || t === "string" || t === "bigint") return v;
      if (t === "symbol" || t === "function") {
        throw dataCloneError(`structuredClone: value of type ${t} could not be cloned`);
      }

      const cached = apply(mapGet, seen, [v]);
      if (cached !== undefined) return cached;

      // Class instances become plain objects with their own properties,
      // whatever they inherit from.
      if (isOrdinary(v)) {
        if (isPlatformObject(v)) throw dataCloneError("structuredClone: object could not be cloned");
        const out = {};
        apply(mapSet, seen, [v, out]);
        return copyOwn(v, out);
      }
      // Browsers reject every proxy, even one around a cloneable object.
      if (raw.SameClass(v, plainProxy)) throw dataCloneError("structuredClone: a Proxy could not be cloned");

      if (v instanceof SafeDate) {
        const out = new SafeDate(apply(dateGetTime, v, []));
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeRegExp) {
        const out = new SafeRegExp(apply(regExpSourceGet, v, []), apply(regExpFlagsGet, v, []));
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeArrayBuffer) {
        return cloneBuffer(v);
      }
      if (v instanceof SafeDataView) {
        const srcBuf = apply(dataViewBufferGet, v, []);
        const offset = apply(dataViewByteOffsetGet, v, []);
        const byteLen = apply(dataViewByteLengthGet, v, []);
        const buf = cloneBuffer(srcBuf);
        const out = new SafeDataView(buf, offset, byteLen);
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (arrayBufferIsView(v)) {
        const Ctor = findTypedArrayCtor(v);
        if (!Ctor) throw dataCloneError("structuredClone: unsupported ArrayBufferView");
        const srcBuf = apply(typedArrayBufferGet, v, []);
        const offset = apply(typedArrayByteOffsetGet, v, []);
        const byteLen = apply(typedArrayByteLengthGet, v, []);
        const buf = cloneBuffer(srcBuf);
        const out = new Ctor(buf, offset, byteLen / Ctor.BYTES_PER_ELEMENT);
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeDOMException) {
        const out = new SafeDOMException(v.message, v.name);
        apply(mapSet, seen, [v, out]);
        return out;
      }
      const ErrCtor = findErrorCtor(v);
      if (ErrCtor) {
        const out = new ErrCtor(v.message);
        apply(mapSet, seen, [v, out]);
        if (v.name !== out.name) out.name = v.name;
        if ("cause" in v) out.cause = clone(v.cause);
        return out;
      }
      if (v instanceof SafeBoolean) {
        const out = new SafeBoolean(Boolean.prototype.valueOf.call(v));
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeNumber) {
        const out = new SafeNumber(Number.prototype.valueOf.call(v));
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeString) {
        const out = new SafeString(String.prototype.valueOf.call(v));
        apply(mapSet, seen, [v, out]);
        return out;
      }
      if (v instanceof SafeMap) {
        const out = new SafeMap();
        apply(mapSet, seen, [v, out]);
        apply(mapForEach, v, [
          (val, key) => {
            apply(mapSet, out, [clone(key), clone(val)]);
          },
        ]);
        return out;
      }
      if (v instanceof SafeSet) {
        const out = new SafeSet();
        apply(mapSet, seen, [v, out]);
        apply(setForEach, v, [
          (item) => {
            apply(setAdd, out, [clone(item)]);
          },
        ]);
        return out;
      }
      if (isArray(v)) {
        const out = new P.SafeArray(v.length);
        apply(mapSet, seen, [v, out]);
        return copyOwn(v, out);
      }

      // What is left has internal state that can't be cloned: promises, weak
      // collections, iterators, generators and so on.
      throw dataCloneError("structuredClone: object could not be cloned");
    };

    const result = clone(value);
    // Detach any transferred buffers that weren't referenced inside value.
    for (let i = 0; i < transferList.length; i++) {
      const buf = transferList[i];
      if (apply(mapGet, seen, [buf]) === undefined) {
        apply(arrayBufferTransfer, buf, []);
      }
    }
    return result;
  };
  defineWeb("structuredClone", structuredClone);

  // --- performance ---
  // clock.js picks the time source: native, or quickjs.Config.Clock.
  const { perfNow, timeOrigin } = P;
  const emptyEntries = () => [];
  const noop = () => {};
  const perfObj = freeze({
    now: () => perfNow(),
    timeOrigin,
    toJSON: () => ({ timeOrigin }),
    mark: noop,
    measure: noop,
    clearMarks: noop,
    clearMeasures: noop,
    getEntries: emptyEntries,
    getEntriesByName: emptyEntries,
    getEntriesByType: emptyEntries,
    [toStringTag]: "Performance",
  });
  defineWeb("performance", perfObj);

  // --- Lock quickjs-ng native Web globals ---
  if (typeof g.atob === "function") defineWeb("atob", g.atob);
  if (typeof g.btoa === "function") defineWeb("btoa", g.btoa);
  if (typeof g.DOMException === "function") defineWeb("DOMException", g.DOMException);
  if (typeof g.WeakRef === "function") defineWeb("WeakRef", g.WeakRef);
  if (typeof g.FinalizationRegistry === "function") defineWeb("FinalizationRegistry", g.FinalizationRegistry);
  if (typeof g.queueMicrotask === "function") {
    defineWeb("queueMicrotask", g.queueMicrotask);
  } else {
    defineWeb("queueMicrotask", (fn) => void apply(promiseResolve, SafePromise, []).then(fn));
  }

  // --- Intl-delegating toLocale*String / localeCompare hooks ---
  // Installed before lockdown.js freezes Number.prototype and String.prototype,
  // so @lunarhue/gosolid-intl can populate globalThis.Intl without patching
  // frozen prototypes.
  let warnedNoIntl = false;
  const warnMissingIntl = (method, locales) => {
    if (locales === undefined || warnedNoIntl) return;
    warnedNoIntl = true;
    raw.Log(
      stringify({
        level: "warn",
        msg: `${method} called with locales, but Intl is not installed in QuickJS; enable gosolid({ intl: { locales: [...] } }) with @lunarhue/gosolid-intl`,
      }),
    );
  };
  // gosolid-intl has no Collator, so this suggests the Go one, which is opt-in.
  // The separate flag keeps an earlier toLocaleString warning from hiding this one.
  let warnedNoCollator = false;
  const warnMissingCollator = (locales) => {
    if (locales === undefined || warnedNoCollator) return;
    warnedNoCollator = true;
    raw.Log(
      stringify({
        level: "warn",
        msg: "String.prototype.localeCompare called with locales, but QuickJS has no Intl.Collator (@lunarhue/gosolid-intl does not add one), so strings compare in code-unit order. A list sorted this way can differ from the browser's order, and after hydration it can keep the server's order while clicks select the wrong item. Turn on the Go collator with quickjs.WithCollator(collator.New()) from github.com/lunarhue/gosolid/go/engine/quickjs/collator, or with gosolid-ssr -collator. Or sort in a Go loader and render that order in the client without sorting again",
      }),
    );
  };

  const nativeNumberToLocale = Number.prototype.toLocaleString;
  const nativeBigIntToLocale = typeof BigInt !== "undefined" ? BigInt.prototype.toLocaleString : null;
  const nativeDateToLocale = Date.prototype.toLocaleString;
  const nativeDateToLocaleDate = Date.prototype.toLocaleDateString;
  const nativeDateToLocaleTime = Date.prototype.toLocaleTimeString;
  const nativeArrayToLocale = Array.prototype.toLocaleString;
  const nativeTypedArrayToLocale = typedArrayProto.toLocaleString;
  const typedArrayLengthGet = getOwnPropertyDescriptor(typedArrayProto, "length").get;
  const nativeLocaleCompare = String.prototype.localeCompare;

  const patchProto = (proto, name, fn) => {
    defineProperty(proto, name, { value: fn, writable: true, enumerable: false, configurable: true });
  };

  patchProto(Number.prototype, "toLocaleString", function toLocaleString(locales, options) {
    const intl = g.Intl;
    if (intl && typeof intl.NumberFormat === "function") {
      return new intl.NumberFormat(locales, options).format(this);
    }
    warnMissingIntl("Number.prototype.toLocaleString", locales);
    return apply(nativeNumberToLocale, this, arguments);
  });

  if (nativeBigIntToLocale) {
    patchProto(BigInt.prototype, "toLocaleString", function toLocaleString(locales, options) {
      const intl = g.Intl;
      if (intl && typeof intl.NumberFormat === "function") {
        return new intl.NumberFormat(locales, options).format(this);
      }
      warnMissingIntl("BigInt.prototype.toLocaleString", locales);
      return apply(nativeBigIntToLocale, this, arguments);
    });
  }

  // ECMA-402's defaults: each method fills in the date or time fields it needs
  // when the options name none of them. DateTimeFormat alone defaults to a date.
  const hasDateField = (o) =>
    o.weekday !== undefined || o.year !== undefined || o.month !== undefined || o.day !== undefined;
  const hasTimeField = (o) =>
    o.dayPeriod !== undefined ||
    o.hour !== undefined ||
    o.minute !== undefined ||
    o.second !== undefined ||
    o.fractionalSecondDigits !== undefined;
  const withDate = (o) => ({ __proto__: o, year: "numeric", month: "numeric", day: "numeric" });
  const withTime = (o) => ({ __proto__: o, hour: "numeric", minute: "numeric", second: "numeric" });

  const dateTimeOptions = (o) =>
    o.dateStyle !== undefined || o.timeStyle !== undefined || hasDateField(o) || hasTimeField(o)
      ? o
      : withTime(withDate(o));
  const dateOptions = (o) => {
    if (o.timeStyle !== undefined) throw new SafeTypeError("Invalid option : timeStyle");
    return o.dateStyle !== undefined || hasDateField(o) ? o : withDate(o);
  };
  const timeOptions = (o) => {
    if (o.dateStyle !== undefined) throw new SafeTypeError("Invalid option : dateStyle");
    return o.timeStyle !== undefined || hasTimeField(o) ? o : withTime(o);
  };

  const dateLocaleDelegate = (methodName, nativeFn, fillOptions) =>
    function toLocale(locales, options) {
      const intl = g.Intl;
      if (intl && typeof intl.DateTimeFormat === "function") {
        // DateTimeFormat.format throws for an invalid date; these methods don't.
        const time = apply(dateGetTime, this, []);
        if (time !== time) return "Invalid Date";
        // DateTimeFormat throws the TypeError for null.
        const opts = options === null ? null : fillOptions(options === undefined ? { __proto__: null } : options);
        return new intl.DateTimeFormat(locales, opts).format(this);
      }
      warnMissingIntl(methodName, locales);
      return apply(nativeFn, this, arguments);
    };

  patchProto(Date.prototype, "toLocaleString", dateLocaleDelegate("Date.prototype.toLocaleString", nativeDateToLocale, dateTimeOptions));
  patchProto(Date.prototype, "toLocaleDateString", dateLocaleDelegate("Date.prototype.toLocaleDateString", nativeDateToLocaleDate, dateOptions));
  patchProto(Date.prototype, "toLocaleTimeString", dateLocaleDelegate("Date.prototype.toLocaleTimeString", nativeDateToLocaleTime, timeOptions));

  patchProto(Array.prototype, "toLocaleString", function toLocaleString(locales, options) {
    const intl = g.Intl;
    if (intl && (typeof intl.NumberFormat === "function" || typeof intl.DateTimeFormat === "function")) {
      const len = this.length >>> 0;
      let out = "";
      for (let i = 0; i < len; i++) {
        if (i > 0) out += ",";
        const el = this[i];
        if (el !== null && el !== undefined) {
          out += el.toLocaleString(locales, options);
        }
      }
      return out;
    }
    warnMissingIntl("Array.prototype.toLocaleString", locales);
    return apply(nativeArrayToLocale, this, arguments);
  });

  // Every typed array class inherits this one. The native method drops the
  // arguments instead of passing them to each element.
  patchProto(typedArrayProto, "toLocaleString", function toLocaleString(locales, options) {
    const intl = g.Intl;
    if (intl && typeof intl.NumberFormat === "function") {
      const len = apply(typedArrayLengthGet, this, []);
      // The native method throws for a detached buffer, whose length reads 0.
      if (len === 0) return apply(nativeTypedArrayToLocale, this, []);
      let out = "";
      for (let i = 0; i < len; i++) {
        if (i > 0) out += ",";
        const el = this[i];
        // Formatting an element can shrink the buffer under the array.
        if (el !== undefined) out += el.toLocaleString(locales, options);
      }
      return out;
    }
    warnMissingIntl("TypedArray.prototype.toLocaleString", locales);
    return apply(nativeTypedArrayToLocale, this, arguments);
  });

  // A sort calls localeCompare thousands of times with the same locale, so keep
  // the last collator made without options.
  let lastCollator = null;
  P.onReset(() => {
    lastCollator = null;
  });
  const collatorFor = (Collator, locales, options) => {
    if (options !== undefined || (locales !== undefined && typeof locales !== "string")) return new Collator(locales, options);
    if (lastCollator === null || lastCollator.Collator !== Collator || lastCollator.locales !== locales) {
      lastCollator = { Collator, locales, collator: new Collator(locales) };
    }
    return lastCollator.collator;
  };

  patchProto(String.prototype, "localeCompare", function localeCompare(that, locales, options) {
    const intl = g.Intl;
    if (intl && typeof intl.Collator === "function") {
      return collatorFor(intl.Collator, locales, options).compare(this, that);
    }
    warnMissingCollator(locales);
    return apply(nativeLocaleCompare, this, arguments);
  });
})();
