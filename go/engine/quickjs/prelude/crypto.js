// Web Crypto API: crypto.getRandomValues and crypto.randomUUID (backed by
// quickjs.Config.Crypto via __qjsRandom), crypto.subtle.digest (via
// __qjsDigest), and rejecting stubs for the rest of crypto.subtle.
// crypto and crypto.subtle stay mutable until lockdown.js freezes them, so
// extension preludes can install sign, verify and the like.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    raw,
    defineWeb,
    freezeAtLockdown,
    apply,
    bufferBytes,
    stringSlice,
    stringIndexOf,
    uint8SetFromBase64,
    uint8ToBase64,
    uint8FromBase64,
    typedArrayBufferGet,
    typedArrayByteOffsetGet,
    typedArrayByteLengthGet,
    promiseReject,
    promiseResolve,
    SafePromise,
    SafeString,
    SafeTypeError,
    SafeDOMException,
    SafeUint8Array,
    SafeInt8Array,
    SafeUint8ClampedArray,
    SafeInt16Array,
    SafeUint16Array,
    SafeInt32Array,
    SafeUint32Array,
    SafeBigInt64Array,
    SafeBigUint64Array,
    toStringTag,
  } = P;

  const MAX_RANDOM_BYTES = 65536;
  // quickjs.maxDigestBytes has the same value.
  const MAX_DIGEST_BYTES = 16 * 1024 * 1024;

  const isIntegerTypedArray = (v) =>
    v instanceof SafeInt8Array ||
    v instanceof SafeUint8Array ||
    v instanceof SafeUint8ClampedArray ||
    v instanceof SafeInt16Array ||
    v instanceof SafeUint16Array ||
    v instanceof SafeInt32Array ||
    v instanceof SafeUint32Array ||
    v instanceof SafeBigInt64Array ||
    v instanceof SafeBigUint64Array;

  const reject = (err) => apply(promiseReject, SafePromise, [err]);
  const unsupported = (method) => () =>
    reject(new SafeDOMException(`crypto.subtle.${method} is not supported in QuickJS SSR`, "NotSupportedError"));

  // WebCrypto's algorithm normalization: a string, or an object with a name.
  const algorithmName = (algorithm) => {
    if (typeof algorithm === "string") return algorithm;
    if (algorithm !== null && (typeof algorithm === "object" || typeof algorithm === "function")) {
      const name = algorithm.name;
      if (name === undefined) throw new SafeTypeError("crypto.subtle.digest: algorithm needs a name");
      return SafeString(name);
    }
    throw new SafeTypeError("crypto.subtle.digest: algorithm must be a string or an object with a name");
  };

  const digest = (algorithm, data) => {
    let arg;
    try {
      const name = algorithmName(algorithm);
      const bytes = bufferBytes(data);
      if (bytes === null) {
        throw new SafeTypeError("crypto.subtle.digest: data must be an ArrayBuffer or ArrayBufferView");
      }
      if (apply(typedArrayByteLengthGet, bytes, []) > MAX_DIGEST_BYTES) {
        throw new SafeDOMException(
          `crypto.subtle.digest: data is over ${MAX_DIGEST_BYTES} bytes`,
          "QuotaExceededError",
        );
      }
      // No supported name holds a newline, and the host splits on the first.
      if (apply(stringIndexOf, name, ["\n"]) !== -1) {
        throw new SafeDOMException("crypto.subtle.digest: unsupported algorithm", "NotSupportedError");
      }
      arg = name + "\n" + apply(uint8ToBase64, bytes, []);
    } catch (e) {
      return reject(e);
    }
    // Outside the try: the error that ends an interrupted render must
    // propagate, not become a rejection.
    const res = raw.Digest(arg);
    const rest = apply(stringSlice, res, [1]);
    if (res[0] === "+") {
      const out = apply(uint8FromBase64, SafeUint8Array, [rest]);
      return apply(promiseResolve, SafePromise, [apply(typedArrayBufferGet, out, [])]);
    }
    return reject(new SafeDOMException(rest, res[0] === "N" ? "NotSupportedError" : "OperationError"));
  };

  const subtle = {
    digest(algorithm, data) {
      return digest(algorithm, data);
    },
    encrypt: unsupported("encrypt"),
    decrypt: unsupported("decrypt"),
    sign: unsupported("sign"),
    verify: unsupported("verify"),
    generateKey: unsupported("generateKey"),
    deriveKey: unsupported("deriveKey"),
    deriveBits: unsupported("deriveBits"),
    importKey: unsupported("importKey"),
    exportKey: unsupported("exportKey"),
    wrapKey: unsupported("wrapKey"),
    unwrapKey: unsupported("unwrapKey"),
    [toStringTag]: "SubtleCrypto",
  };

  const cryptoObj = {
    getRandomValues(typedArray) {
      if (!isIntegerTypedArray(typedArray)) {
        throw new SafeTypeError(
          "crypto.getRandomValues: argument must be an integer TypedArray (Int8..BigUint64)",
        );
      }
      const byteLength = apply(typedArrayByteLengthGet, typedArray, []);
      if (byteLength > MAX_RANDOM_BYTES) {
        throw new SafeDOMException(
          `The ArrayBufferView's byte length (${byteLength}) exceeds the number of bytes of entropy available via this API (${MAX_RANDOM_BYTES}).`,
          "QuotaExceededError",
        );
      }
      if (byteLength === 0) return typedArray;
      const b64 = raw.Random(SafeString(byteLength));
      const view = new SafeUint8Array(
        apply(typedArrayBufferGet, typedArray, []),
        apply(typedArrayByteOffsetGet, typedArray, []),
        byteLength,
      );
      apply(uint8SetFromBase64, view, [b64]);
      return typedArray;
    },
    randomUUID() {
      return raw.Random("uuid");
    },
    subtle,
    [toStringTag]: "Crypto",
  };

  // crypto.subtle can't be swapped for another object, even before
  // lockdown, so the frozen one is the one the bundle sees.
  P.defineProperty(cryptoObj, "subtle", { value: subtle, writable: false, enumerable: true, configurable: false });
  freezeAtLockdown(subtle);
  freezeAtLockdown(cryptoObj);
  defineWeb("crypto", cryptoObj);
})();
