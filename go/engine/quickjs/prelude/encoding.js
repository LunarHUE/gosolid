// WHATWG Encoding Standard: TextEncoder and UTF-8 TextDecoder.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    defineWeb,
    registerClass,
    apply,
    arrayPush,
    arrayJoin,
    fromCharCode,
    fromCodePoint,
    stringToWellFormed,
    stringToLowerCase,
    stringCharCodeAt,
    arrayBufferIsView,
    typedArrayBufferGet,
    typedArrayByteOffsetGet,
    typedArrayByteLengthGet,
    dataViewBufferGet,
    dataViewByteOffsetGet,
    dataViewByteLengthGet,
    arrayBufferByteLengthGet,
    SafeString,
    SafeBoolean,
    SafeTypeError,
    SafeRangeError,
    SafeArrayBuffer,
    SafeDataView,
    SafeUint8Array,
    toStringTag,
  } = P;

  // bufferBytes returns a Uint8Array over the bytes of an ArrayBuffer or
  // ArrayBufferView, or null for anything else.
  const bufferBytes = (input) => {
    if (input instanceof SafeArrayBuffer) {
      const len = apply(arrayBufferByteLengthGet, input, []);
      return new SafeUint8Array(input, 0, len);
    }
    if (input instanceof SafeDataView) {
      return new SafeUint8Array(
        apply(dataViewBufferGet, input, []),
        apply(dataViewByteOffsetGet, input, []),
        apply(dataViewByteLengthGet, input, []),
      );
    }
    if (arrayBufferIsView(input)) {
      return new SafeUint8Array(
        apply(typedArrayBufferGet, input, []),
        apply(typedArrayByteOffsetGet, input, []),
        apply(typedArrayByteLengthGet, input, []),
      );
    }
    return null;
  };

  const toBytes = (input) => {
    if (input === undefined) return new SafeUint8Array(0);
    const bytes = bufferBytes(input);
    if (bytes === null) {
      throw new SafeTypeError("TextDecoder.decode: input must be an ArrayBuffer or ArrayBufferView");
    }
    return bytes;
  };

  class TextEncoder {
    get encoding() {
      return "utf-8";
    }

    encode(input = "") {
      const str = apply(stringToWellFormed, SafeString(input), []);
      const len = str.length;
      // Pass 1: exact UTF-8 byte length.
      let byteLen = 0;
      for (let i = 0; i < len; i++) {
        const c = apply(stringCharCodeAt, str, [i]);
        if (c < 0x80) {
          byteLen += 1;
        } else if (c < 0x800) {
          byteLen += 2;
        } else if (c >= 0xd800 && c <= 0xdbff) {
          byteLen += 4;
          i++;
        } else {
          byteLen += 3;
        }
      }
      // Pass 2: encode directly into a single Uint8Array.
      const out = new SafeUint8Array(byteLen);
      let p = 0;
      for (let i = 0; i < len; i++) {
        const c = apply(stringCharCodeAt, str, [i]);
        if (c < 0x80) {
          out[p++] = c;
        } else if (c < 0x800) {
          out[p++] = 0xc0 | (c >> 6);
          out[p++] = 0x80 | (c & 0x3f);
        } else if (c >= 0xd800 && c <= 0xdbff) {
          const lo = apply(stringCharCodeAt, str, [++i]);
          const cp = 0x10000 + (((c - 0xd800) << 10) | (lo - 0xdc00));
          out[p++] = 0xf0 | (cp >> 18);
          out[p++] = 0x80 | ((cp >> 12) & 0x3f);
          out[p++] = 0x80 | ((cp >> 6) & 0x3f);
          out[p++] = 0x80 | (cp & 0x3f);
        } else {
          out[p++] = 0xe0 | (c >> 12);
          out[p++] = 0x80 | ((c >> 6) & 0x3f);
          out[p++] = 0x80 | (c & 0x3f);
        }
      }
      return out;
    }

    encodeInto(source, destination) {
      if (!(destination instanceof SafeUint8Array)) {
        throw new SafeTypeError("TextEncoder.encodeInto: destination must be a Uint8Array");
      }
      const str = SafeString(source);
      const len = str.length;
      const cap = apply(typedArrayByteLengthGet, destination, []);
      let read = 0;
      let written = 0;
      while (read < len) {
        const c = apply(stringCharCodeAt, str, [read]);
        if (c < 0x80) {
          if (written + 1 > cap) break;
          destination[written++] = c;
          read += 1;
        } else if (c < 0x800) {
          if (written + 2 > cap) break;
          destination[written++] = 0xc0 | (c >> 6);
          destination[written++] = 0x80 | (c & 0x3f);
          read += 1;
        } else if (c >= 0xd800 && c <= 0xdbff) {
          const next = read + 1 < len ? apply(stringCharCodeAt, str, [read + 1]) : 0;
          if (next >= 0xdc00 && next <= 0xdfff) {
            if (written + 4 > cap) break;
            const cp = 0x10000 + (((c - 0xd800) << 10) | (next - 0xdc00));
            destination[written++] = 0xf0 | (cp >> 18);
            destination[written++] = 0x80 | ((cp >> 12) & 0x3f);
            destination[written++] = 0x80 | ((cp >> 6) & 0x3f);
            destination[written++] = 0x80 | (cp & 0x3f);
            read += 2;
          } else {
            if (written + 3 > cap) break;
            destination[written++] = 0xef;
            destination[written++] = 0xbf;
            destination[written++] = 0xbd;
            read += 1;
          }
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          if (written + 3 > cap) break;
          destination[written++] = 0xef;
          destination[written++] = 0xbf;
          destination[written++] = 0xbd;
          read += 1;
        } else {
          if (written + 3 > cap) break;
          destination[written++] = 0xe0 | (c >> 12);
          destination[written++] = 0x80 | ((c >> 6) & 0x3f);
          destination[written++] = 0x80 | (c & 0x3f);
          read += 1;
        }
      }
      return { read, written };
    }

    get [toStringTag]() {
      return "TextEncoder";
    }
  }

  // ASCII whitespace trim per WHATWG Encoding Standard (tab, LF, FF, CR, space).
  const trimAsciiWhitespace = (s) => {
    let start = 0;
    let end = s.length;
    while (start < end) {
      const c = apply(stringCharCodeAt, s, [start]);
      if (c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20) start++;
      else break;
    }
    while (end > start) {
      const c = apply(stringCharCodeAt, s, [end - 1]);
      if (c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20) end--;
      else break;
    }
    return apply(P.stringSlice, s, [start, end]);
  };

  const isUtf8Label = (label) => {
    const norm = apply(stringToLowerCase, trimAsciiWhitespace(SafeString(label)), []);
    return (
      norm === "utf-8" ||
      norm === "utf8" ||
      norm === "unicode-1-1-utf-8" ||
      norm === "unicode11utf8" ||
      norm === "unicode20utf8" ||
      norm === "x-unicode20utf8"
    );
  };

  class TextDecoder {
    #fatal;
    #ignoreBOM;
    #codePoint = 0;
    #bytesSeen = 0;
    #bytesNeeded = 0;
    #lower = 0x80;
    #upper = 0xbf;
    #bomSeen = false;
    #streaming = false;

    constructor(label = "utf-8", options = undefined) {
      if (!isUtf8Label(label)) {
        throw new SafeRangeError(`TextDecoder: unsupported encoding "${SafeString(label)}" (only UTF-8 is supported)`);
      }
      const opts = options && typeof options === "object" ? options : null;
      this.#fatal = opts ? SafeBoolean(opts.fatal) : false;
      this.#ignoreBOM = opts ? SafeBoolean(opts.ignoreBOM) : false;
    }

    get encoding() {
      return "utf-8";
    }
    get fatal() {
      return this.#fatal;
    }
    get ignoreBOM() {
      return this.#ignoreBOM;
    }

    #resetState() {
      this.#codePoint = 0;
      this.#bytesSeen = 0;
      this.#bytesNeeded = 0;
      this.#lower = 0x80;
      this.#upper = 0xbf;
      this.#bomSeen = false;
      this.#streaming = false;
    }

    decode(input = undefined, options = undefined) {
      const stream = Boolean(options && typeof options === "object" && options.stream);
      if (!this.#streaming) {
        this.#resetState();
      }
      const bytes = toBytes(input);
      const len = bytes.length;
      const chunks = [];
      let buf = "";

      const emit = (cp) => {
        if (!this.#bomSeen) {
          this.#bomSeen = true;
          if (cp === 0xfeff && !this.#ignoreBOM) return;
        }
        buf += cp <= 0xffff ? fromCharCode(cp) : fromCodePoint(cp);
        if (buf.length >= 4096) {
          apply(arrayPush, chunks, [buf]);
          buf = "";
        }
      };

      const fail = () => {
        if (this.#fatal) {
          this.#resetState();
          throw new SafeTypeError("TextDecoder.decode: invalid UTF-8 byte sequence");
        }
        emit(0xfffd);
      };

      for (let i = 0; i < len; i++) {
        const b = bytes[i];
        if (this.#bytesNeeded === 0) {
          if (b <= 0x7f) {
            emit(b);
          } else if (b >= 0xc2 && b <= 0xdf) {
            this.#bytesNeeded = 1;
            this.#codePoint = b & 0x1f;
          } else if (b >= 0xe0 && b <= 0xef) {
            if (b === 0xe0) this.#lower = 0xa0;
            if (b === 0xed) this.#upper = 0x9f;
            this.#bytesNeeded = 2;
            this.#codePoint = b & 0x0f;
          } else if (b >= 0xf0 && b <= 0xf4) {
            if (b === 0xf0) this.#lower = 0x90;
            if (b === 0xf4) this.#upper = 0x8f;
            this.#bytesNeeded = 3;
            this.#codePoint = b & 0x07;
          } else {
            fail();
          }
          continue;
        }

        if (b < this.#lower || b > this.#upper) {
          this.#codePoint = 0;
          this.#bytesNeeded = 0;
          this.#bytesSeen = 0;
          this.#lower = 0x80;
          this.#upper = 0xbf;
          // Reprocess current byte as a fresh lead byte per WHATWG spec.
          i--;
          fail();
          continue;
        }

        this.#lower = 0x80;
        this.#upper = 0xbf;
        this.#codePoint = (this.#codePoint << 6) | (b & 0x3f);
        this.#bytesSeen++;
        if (this.#bytesSeen === this.#bytesNeeded) {
          const cp = this.#codePoint;
          this.#codePoint = 0;
          this.#bytesNeeded = 0;
          this.#bytesSeen = 0;
          emit(cp);
        }
      }

      if (!stream) {
        if (this.#bytesNeeded !== 0) {
          this.#resetState();
          fail();
        } else {
          this.#resetState();
        }
      } else {
        this.#streaming = true;
      }

      if (buf.length > 0) apply(arrayPush, chunks, [buf]);
      return chunks.length === 0 ? "" : chunks.length === 1 ? chunks[0] : apply(arrayJoin, chunks, [""]);
    }

    get [toStringTag]() {
      return "TextDecoder";
    }
  }

  defineWeb("TextEncoder", TextEncoder);
  defineWeb("TextDecoder", TextDecoder);

  registerClass(TextEncoder);
  registerClass(TextDecoder);
  P.TextEncoder = TextEncoder;
  P.TextDecoder = TextDecoder;
  P.bufferBytes = bufferBytes;
})();
