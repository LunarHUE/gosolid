// Web Crypto API: crypto.getRandomValues, crypto.randomUUID (backed by Go
// crypto/rand via __qjsRandom) and a rejecting crypto.subtle stub.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    raw,
    defineWeb,
    freeze,
    apply,
    uint8SetFromBase64,
    typedArrayBufferGet,
    typedArrayByteOffsetGet,
    typedArrayByteLengthGet,
    promiseReject,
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

  const unsupported = (method) => () =>
    apply(promiseReject, SafePromise, [
      new SafeDOMException(`crypto.subtle.${method} is not supported in QuickJS SSR`, "NotSupportedError"),
    ]);

  const subtle = freeze({
    digest: unsupported("digest"),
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
  });

  const cryptoObj = freeze({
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
  });

  defineWeb("crypto", cryptoObj);
})();
