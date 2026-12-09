// Prototype lockdown: tame commonly-shadowed properties, freeze core
// prototypes and Date, every added Web class and crypto/crypto.subtle, and remove the
// temporary __qjsPrelude scratch object before the server bundle evaluates.
// Extension preludes run just before this script.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const { defineProperty, freeze, getOwnPropertyDescriptor, ownKeys, sealedClasses, lateFrozen, SafeTypeError, SafeString } =
    P;

  // A frozen prototype makes its data properties read-only for every
  // object that inherits them, so `this.name = "NotFound"` in an Error
  // subclass, or `counts["constructor"] = 1` on a plain object, would
  // throw. For properties code commonly shadows, swap the value for an
  // accessor: reads return the original, and a write through an inheriting
  // object defines an own property on that object instead. A write to the
  // prototype itself still throws. Hot methods stay plain values.
  const tame = (proto, keys) => {
    const list = keys === "*" ? ownKeys(proto) : keys;
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      const d = getOwnPropertyDescriptor(proto, k);
      if (!d || !("value" in d) || !d.writable || !d.configurable) continue;
      const value = d.value;
      defineProperty(proto, k, {
        get() {
          return value;
        },
        set(v) {
          if (this === proto) {
            throw new SafeTypeError(`Cannot assign to read only property '${SafeString(k)}' of a frozen prototype`);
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
    [Date.prototype, ["constructor", "toString", "valueOf", "toJSON"]],
  ];
  if (typeof g.DOMException === "function") {
    intrinsics.push([g.DOMException.prototype, ["constructor", "toString", "message", "name", "code"]]);
  }
  for (let i = 0; i < intrinsics.length; i++) {
    const [proto, keys] = intrinsics[i];
    tame(proto, keys);
    freeze(proto);
  }
  if (typeof g.DOMException === "function") {
    freeze(g.DOMException);
  }
  // clock.js may have swapped Date for a Clock-backed wrapper; either way
  // the bundle can't replace Date.now.
  freeze(g.Date);

  const webCommon = ["constructor", "toString", "toJSON"];
  for (let i = 0; i < sealedClasses.length; i++) {
    const [ctor, extra] = sealedClasses[i];
    tame(ctor.prototype, extra || webCommon);
    freeze(ctor.prototype);
    freeze(ctor);
  }

  // Extension preludes have run; seal what they were allowed to extend.
  for (let i = 0; i < lateFrozen.length; i++) {
    freeze(lateFrozen[i]);
  }

  delete g.__qjsPrelude;
})();
