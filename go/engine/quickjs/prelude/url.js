// WHATWG URL Standard: URL and URLSearchParams (pure JS, interruptible).
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    defineWeb,
    registerClass,
    apply,
    arrayPush,
    arraySlice,
    arrayJoin,
    arraySort,
    objectKeys,
    fromCharCode,
    fromCodePoint,
    stringSlice,
    stringToLowerCase,
    stringCharCodeAt,
    stringCodePointAt,
    stringIndexOf,
    stringStartsWith,
    stringSplit,
    stringPadStart,
    floor,
    SafeArray,
    SafeMap,
    SafeWeakMap,
    SafeString,
    SafeNumber,
    SafeTypeError,
    SafeUint8Array,
    TextEncoder,
    TextDecoder,
    toStringTag,
    iteratorSym,
  } = P;

  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;
  const arrayPop = Array.prototype.pop;
  const arraySplice = Array.prototype.splice;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  const HEX = "0123456789ABCDEF";
  const pctEncodeByte = (b) => "%" + HEX[(b >> 4) & 0x0f] + HEX[b & 0x0f];

  const isAsciiDigit = (c) => c >= 0x30 && c <= 0x39;
  const isAsciiUpperAlpha = (c) => c >= 0x41 && c <= 0x5a;
  const isAsciiLowerAlpha = (c) => c >= 0x61 && c <= 0x7a;
  const isAsciiAlpha = (c) => isAsciiUpperAlpha(c) || isAsciiLowerAlpha(c);
  const isAsciiAlnum = (c) => isAsciiAlpha(c) || isAsciiDigit(c);
  const hexVal = (c) => {
    if (c >= 0x30 && c <= 0x39) return c - 0x30;
    if (c >= 0x41 && c <= 0x46) return c - 0x41 + 10;
    if (c >= 0x61 && c <= 0x66) return c - 0x61 + 10;
    return -1;
  };
  const isC0ControlOrSpace = (c) => c <= 0x20;
  const isTabOrNewline = (c) => c === 0x09 || c === 0x0a || c === 0x0d;

  const SPECIAL_PORTS = {
    ftp: 21,
    file: null,
    http: 80,
    https: 443,
    ws: 80,
    wss: 443,
  };
  const isSpecialScheme = (s) =>
    s === "ftp" || s === "file" || s === "http" || s === "https" || s === "ws" || s === "wss";
  const defaultPort = (s) => (isSpecialScheme(s) ? SPECIAL_PORTS[s] : null);

  // WHATWG percent-encode sets.
  const inC0Set = (b) => b <= 0x1f || b > 0x7e;
  const inFragmentSet = (b) => inC0Set(b) || b === 0x20 || b === 0x22 || b === 0x3c || b === 0x3e || b === 0x60;
  const inQuerySet = (b) => inC0Set(b) || b === 0x20 || b === 0x22 || b === 0x23 || b === 0x3c || b === 0x3e;
  const inSpecialQuerySet = (b) => inQuerySet(b) || b === 0x27;
  const inPathSet = (b) =>
    inQuerySet(b) || b === 0x3f || b === 0x60 || b === 0x7b || b === 0x7d;
  const inUserinfoSet = (b) =>
    inPathSet(b) ||
    b === 0x2f ||
    b === 0x3a ||
    b === 0x3b ||
    b === 0x3d ||
    b === 0x40 ||
    (b >= 0x5b && b <= 0x5e) ||
    b === 0x7c;
  const inFormSet = (b) =>
    !(
      b === 0x2a ||
      b === 0x2d ||
      b === 0x2e ||
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      b === 0x5f ||
      (b >= 0x61 && b <= 0x7a)
    );

  const utf8PercentEncodeString = (str, predicate, spaceAsPlus = false) => {
    const bytes = encoder.encode(str);
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (spaceAsPlus && b === 0x20) {
        out += "+";
      } else if (predicate(b)) {
        out += pctEncodeByte(b);
      } else {
        out += fromCharCode(b);
      }
    }
    return out;
  };

  const percentDecodeBytes = (str, plusAsSpace = false) => {
    const raw = encoder.encode(str);
    const out = new SafeUint8Array(raw.length);
    let p = 0;
    for (let i = 0; i < raw.length; i++) {
      const b = raw[i];
      if (plusAsSpace && b === 0x2b) {
        out[p++] = 0x20;
      } else if (b === 0x25 && i + 2 < raw.length) {
        const hi = hexVal(raw[i + 1]);
        const lo = hexVal(raw[i + 2]);
        if (hi >= 0 && lo >= 0) {
          out[p++] = (hi << 4) | lo;
          i += 2;
        } else {
          out[p++] = b;
        }
      } else {
        out[p++] = b;
      }
    }
    return new SafeUint8Array(out.buffer, 0, p);
  };

  const percentDecodeString = (str, plusAsSpace = false) => decoder.decode(percentDecodeBytes(str, plusAsSpace));

  // Minimal RFC 3492 Punycode encoder for non-ASCII domain labels.
  const punycodeEncode = (input) => {
    const cps = [];
    for (let i = 0; i < input.length; i++) {
      const cp = apply(stringCodePointAt, input, [i]);
      apply(arrayPush, cps, [cp]);
      if (cp > 0xffff) i++;
    }
    const base = 36;
    const tMin = 1;
    const tMax = 26;
    const skew = 38;
    const damp = 700;
    const initialBias = 72;
    const initialN = 128;
    const encodeDigit = (d) => (d < 26 ? d + 97 : d - 26 + 48);
    const adapt = (delta, numPoints, firstTime) => {
      delta = firstTime ? floor(delta / damp) : delta >> 1;
      delta += floor(delta / numPoints);
      let k = 0;
      while (delta > ((base - tMin) * tMax) >> 1) {
        delta = floor(delta / (base - tMin));
        k += base;
      }
      return floor(k + ((base - tMin + 1) * delta) / (delta + skew));
    };

    let output = "";
    let basicCount = 0;
    for (let i = 0; i < cps.length; i++) {
      if (cps[i] < 0x80) {
        output += fromCharCode(cps[i]);
        basicCount++;
      }
    }
    let h = basicCount;
    if (basicCount > 0) output += "-";
    let n = initialN;
    let delta = 0;
    let bias = initialBias;
    while (h < cps.length) {
      let m = 0x110000;
      for (let i = 0; i < cps.length; i++) {
        if (cps[i] >= n && cps[i] < m) m = cps[i];
      }
      if (m - n > floor((0x7fffffff - delta) / (h + 1))) return null;
      delta += (m - n) * (h + 1);
      n = m;
      for (let i = 0; i < cps.length; i++) {
        const c = cps[i];
        if (c < n) {
          delta++;
          if (delta > 0x7fffffff) return null;
        } else if (c === n) {
          let q = delta;
          for (let k = base; ; k += base) {
            const t = k <= bias ? tMin : k >= bias + tMax ? tMax : k - bias;
            if (q < t) break;
            output += fromCharCode(encodeDigit(t + ((q - t) % (base - t))));
            q = floor((q - t) / (base - t));
          }
          output += fromCharCode(encodeDigit(q));
          bias = adapt(delta, h + 1, h === basicCount);
          delta = 0;
          h++;
        }
      }
      delta++;
      n++;
    }
    return output;
  };

  const isForbiddenHostCodePoint = (c) =>
    c <= 0x20 ||
    c === 0x23 ||
    c === 0x2f ||
    c === 0x3a ||
    c === 0x3c ||
    c === 0x3e ||
    c === 0x3f ||
    c === 0x40 ||
    c === 0x5b ||
    c === 0x5c ||
    c === 0x5d ||
    c === 0x5e ||
    c === 0x7c;

  const isForbiddenDomainCodePoint = (c) =>
    isForbiddenHostCodePoint(c) || c <= 0x1f || c === 0x25 || c === 0x7f;

  // WHATWG IPv4 number parser.
  const parseIPv4Number = (input) => {
    if (input.length === 0) return -1;
    let R = 10;
    let s = input;
    if (s.length >= 2 && (apply(stringStartsWith, s, ["0x"]) || apply(stringStartsWith, s, ["0X"]))) {
      s = apply(stringSlice, s, [2]);
      R = 16;
    } else if (s.length >= 2 && apply(stringCharCodeAt, s, [0]) === 0x30) {
      s = apply(stringSlice, s, [1]);
      R = 8;
    }
    if (s.length === 0) return 0;
    let val = 0;
    for (let i = 0; i < s.length; i++) {
      const c = apply(stringCharCodeAt, s, [i]);
      let d = -1;
      if (R === 16) d = hexVal(c);
      else if (R === 8) d = c >= 0x30 && c <= 0x37 ? c - 0x30 : -1;
      else d = isAsciiDigit(c) ? c - 0x30 : -1;
      if (d < 0) return -1;
      val = val * R + d;
      if (val > 0xffffffff) return -1;
    }
    return val;
  };

  const endsInNumber = (domain) => {
    const parts = apply(stringSplit, domain, ["."]);
    if (parts.length > 0 && parts[parts.length - 1] === "") {
      if (parts.length === 1) return false;
      apply(arrayPop, parts, []);
    }
    const last = parts[parts.length - 1];
    if (last.length === 0) return false;
    let allDigits = true;
    for (let i = 0; i < last.length; i++) {
      if (!isAsciiDigit(apply(stringCharCodeAt, last, [i]))) {
        allDigits = false;
        break;
      }
    }
    if (allDigits) return true;
    return parseIPv4Number(last) >= 0;
  };

  const parseIPv4 = (domain) => {
    const parts = apply(stringSplit, domain, ["."]);
    if (parts.length > 0 && parts[parts.length - 1] === "") {
      if (parts.length > 1) apply(arrayPop, parts, []);
    }
    if (parts.length > 4 || parts.length === 0) return null;
    const nums = [];
    for (let i = 0; i < parts.length; i++) {
      const n = parseIPv4Number(parts[i]);
      if (n < 0) return null;
      apply(arrayPush, nums, [n]);
    }
    for (let i = 0; i < nums.length - 1; i++) {
      if (nums[i] > 255) return null;
    }
    const lastLimit = 256 ** (5 - nums.length);
    if (nums[nums.length - 1] >= lastLimit) return null;
    let ipv4 = nums[nums.length - 1];
    for (let i = 0; i < nums.length - 1; i++) {
      ipv4 += nums[i] * 256 ** (3 - i);
    }
    return ipv4;
  };

  const serializeIPv4 = (n) =>
    `${(n >>> 24) & 0xff}.${(n >>> 16) & 0xff}.${(n >>> 8) & 0xff}.${n & 0xff}`;

  const parseIPv6 = (input) => {
    const addr = [0, 0, 0, 0, 0, 0, 0, 0];
    let pieceIndex = 0;
    let compress = null;
    let pointer = 0;
    const len = input.length;

    if (pointer < len && apply(stringCharCodeAt, input, [pointer]) === 0x3a) {
      if (pointer + 1 >= len || apply(stringCharCodeAt, input, [pointer + 1]) !== 0x3a) return null;
      pointer += 2;
      pieceIndex++;
      compress = pieceIndex;
    }

    while (pointer < len) {
      if (pieceIndex === 8) return null;
      if (apply(stringCharCodeAt, input, [pointer]) === 0x3a) {
        if (compress !== null) return null;
        pointer++;
        pieceIndex++;
        compress = pieceIndex;
        continue;
      }
      let value = 0;
      let length = 0;
      while (length < 4 && pointer < len) {
        const d = hexVal(apply(stringCharCodeAt, input, [pointer]));
        if (d < 0) break;
        value = (value << 4) | d;
        pointer++;
        length++;
      }
      if (pointer < len && apply(stringCharCodeAt, input, [pointer]) === 0x2e) {
        if (length === 0) return null;
        pointer -= length;
        if (pieceIndex > 6) return null;
        let numbersSeen = 0;
        while (pointer < len) {
          let ipv4Piece = null;
          if (numbersSeen > 0) {
            if (apply(stringCharCodeAt, input, [pointer]) === 0x2e && numbersSeen < 4) pointer++;
            else return null;
          }
          if (pointer >= len || !isAsciiDigit(apply(stringCharCodeAt, input, [pointer]))) return null;
          while (pointer < len && isAsciiDigit(apply(stringCharCodeAt, input, [pointer]))) {
            const d = apply(stringCharCodeAt, input, [pointer]) - 0x30;
            if (ipv4Piece === null) ipv4Piece = d;
            else if (ipv4Piece === 0) return null;
            else ipv4Piece = ipv4Piece * 10 + d;
            if (ipv4Piece > 255) return null;
            pointer++;
          }
          addr[pieceIndex] = (addr[pieceIndex] << 8) | ipv4Piece;
          numbersSeen++;
          if (numbersSeen === 2 || numbersSeen === 4) pieceIndex++;
        }
        if (numbersSeen !== 4) return null;
        break;
      } else if (pointer < len && apply(stringCharCodeAt, input, [pointer]) === 0x3a) {
        pointer++;
        if (pointer >= len) return null;
      } else if (pointer < len) {
        return null;
      }
      addr[pieceIndex] = value;
      pieceIndex++;
    }

    if (compress !== null) {
      let swaps = pieceIndex - compress;
      pieceIndex = 7;
      while (pieceIndex !== 0 && swaps > 0) {
        const tmp = addr[pieceIndex];
        addr[pieceIndex] = addr[compress + swaps - 1];
        addr[compress + swaps - 1] = tmp;
        pieceIndex--;
        swaps--;
      }
    } else if (pieceIndex !== 8) {
      return null;
    }
    return addr;
  };

  const serializeIPv6 = (addr) => {
    let bestStart = -1;
    let bestLen = 1;
    let curStart = -1;
    let curLen = 0;
    for (let i = 0; i < 8; i++) {
      if (addr[i] === 0) {
        if (curStart < 0) curStart = i;
        curLen++;
        if (curLen > bestLen) {
          bestLen = curLen;
          bestStart = curStart;
        }
      } else {
        curStart = -1;
        curLen = 0;
      }
    }
    let out = "[";
    let ignoreZero = false;
    for (let i = 0; i < 8; i++) {
      if (ignoreZero && addr[i] === 0) continue;
      ignoreZero = false;
      if (i === bestStart) {
        out += i === 0 ? "::" : ":";
        ignoreZero = true;
        continue;
      }
      out += addr[i].toString(16);
      if (i !== 7) out += ":";
    }
    return out + "]";
  };

  const domainToAscii = (domain) => {
    const labels = apply(stringSplit, domain, ["."]);
    const out = [];
    for (let i = 0; i < labels.length; i++) {
      const label = apply(stringToLowerCase, labels[i], []);
      let nonAscii = false;
      for (let j = 0; j < label.length; j++) {
        if (apply(stringCharCodeAt, label, [j]) >= 0x80) {
          nonAscii = true;
          break;
        }
      }
      if (!nonAscii) {
        apply(arrayPush, out, [label]);
      } else {
        const enc = punycodeEncode(label);
        if (enc === null) return null;
        apply(arrayPush, out, ["xn--" + enc]);
      }
    }
    return apply(arrayJoin, out, ["."]);
  };

  const parseHost = (input, isOpaque) => {
    if (input.length > 0 && apply(stringCharCodeAt, input, [0]) === 0x5b) {
      if (apply(stringCharCodeAt, input, [input.length - 1]) !== 0x5d) return null;
      const ipv6 = parseIPv6(apply(stringSlice, input, [1, input.length - 1]));
      return ipv6 ? { kind: "ipv6", value: ipv6 } : null;
    }
    if (isOpaque) {
      for (let i = 0; i < input.length; i++) {
        const c = apply(stringCharCodeAt, input, [i]);
        if (isForbiddenHostCodePoint(c)) return null;
      }
      return { kind: "opaque", value: utf8PercentEncodeString(input, inC0Set) };
    }
    const decoded = percentDecodeString(input);
    const ascii = domainToAscii(decoded);
    if (ascii === null || ascii.length === 0) return null;
    for (let i = 0; i < ascii.length; i++) {
      if (isForbiddenDomainCodePoint(apply(stringCharCodeAt, ascii, [i]))) return null;
    }
    if (endsInNumber(ascii)) {
      const ipv4 = parseIPv4(ascii);
      return ipv4 === null ? null : { kind: "ipv4", value: ipv4 };
    }
    return { kind: "domain", value: ascii };
  };

  const serializeHost = (host) => {
    if (host === null) return "";
    if (host.kind === "ipv4") return serializeIPv4(host.value);
    if (host.kind === "ipv6") return serializeIPv6(host.value);
    return host.value;
  };

  const isSingleDot = (s) => s === "." || apply(stringToLowerCase, s, []) === "%2e";
  const isDoubleDot = (s) => {
    const l = apply(stringToLowerCase, s, []);
    return l === ".." || l === ".%2e" || l === "%2e." || l === "%2e%2e";
  };
  const isWindowsDriveLetter = (s) =>
    s.length === 2 &&
    isAsciiAlpha(apply(stringCharCodeAt, s, [0])) &&
    (apply(stringCharCodeAt, s, [1]) === 0x3a || apply(stringCharCodeAt, s, [1]) === 0x7c);
  const isNormalizedWindowsDriveLetter = (s) =>
    s.length === 2 && isAsciiAlpha(apply(stringCharCodeAt, s, [0])) && apply(stringCharCodeAt, s, [1]) === 0x3a;

  const shortenPath = (rec) => {
    if (rec.opaquePath || rec.path.length === 0) return;
    if (rec.scheme === "file" && rec.path.length === 1 && isNormalizedWindowsDriveLetter(rec.path[0])) {
      return;
    }
    apply(arrayPop, rec.path, []);
  };

  const cleanInput = (raw) => {
    let start = 0;
    let end = raw.length;
    while (start < end && isC0ControlOrSpace(apply(stringCharCodeAt, raw, [start]))) start++;
    while (end > start && isC0ControlOrSpace(apply(stringCharCodeAt, raw, [end - 1]))) end--;
    let out = "";
    for (let i = start; i < end; i++) {
      const c = apply(stringCharCodeAt, raw, [i]);
      if (!isTabOrNewline(c)) out += fromCharCode(c);
    }
    return out;
  };

  const stripTabsAndNewlines = (raw) => {
    let out = "";
    for (let i = 0; i < raw.length; i++) {
      const c = apply(stringCharCodeAt, raw, [i]);
      if (!isTabOrNewline(c)) out += fromCharCode(c);
    }
    return out;
  };

  const parsePort = (buf, scheme) => {
    if (buf.length === 0) return { ok: true, port: null };
    let port = 0;
    for (let i = 0; i < buf.length; i++) {
      const c = apply(stringCharCodeAt, buf, [i]);
      if (!isAsciiDigit(c)) return { ok: false, port: null };
      port = port * 10 + (c - 0x30);
      if (port > 65535) return { ok: false, port: null };
    }
    const def = defaultPort(scheme);
    return { ok: true, port: port === def ? null : port };
  };

  const copyRecord = (r) => ({
    scheme: r.scheme,
    username: r.username,
    password: r.password,
    host: r.host,
    port: r.port,
    path: r.opaquePath ? r.path : apply(arraySlice, r.path, [0]),
    opaquePath: r.opaquePath,
    query: r.query,
    fragment: r.fragment,
  });

  // Basic WHATWG URL parser supporting full parsing and state-override setters.
  const basicURLParse = (rawInput, base = null, existing = null, stateOverride = null) => {
    const input = existing ? stripTabsAndNewlines(rawInput) : cleanInput(rawInput);
    const url = existing || {
      scheme: "",
      username: "",
      password: "",
      host: null,
      port: null,
      path: [],
      opaquePath: false,
      query: null,
      fragment: null,
    };

    let state = stateOverride || "scheme start";
    let buffer = "";
    let atSignSeen = false;
    let insideBrackets = false;
    let passwordTokenSeen = false;
    let pointer = 0;
    const len = input.length;

    const chAt = (i) => (i < len ? apply(stringCharCodeAt, input, [i]) : -1);

    while (pointer <= len) {
      const c = chAt(pointer);
      switch (state) {
        case "scheme start":
          if (c >= 0 && isAsciiAlpha(c)) {
            buffer += fromCharCode(c >= 0x41 && c <= 0x5a ? c + 32 : c);
            state = "scheme";
          } else if (!stateOverride) {
            state = "no scheme";
            pointer--;
          } else {
            return null;
          }
          break;

        case "scheme":
          if (c >= 0 && (isAsciiAlnum(c) || c === 0x2b || c === 0x2d || c === 0x2e)) {
            buffer += fromCharCode(c >= 0x41 && c <= 0x5a ? c + 32 : c);
          } else if (c === 0x3a) {
            if (stateOverride) {
              if (isSpecialScheme(url.scheme) !== isSpecialScheme(buffer)) return url;
              if ((url.username !== "" || url.password !== "" || url.port !== null) && buffer === "file") {
                return url;
              }
              if (url.scheme === "file" && (url.host === null || url.host.value === "")) return url;
            }
            url.scheme = buffer;
            if (stateOverride) {
              if (url.port !== null && url.port === defaultPort(url.scheme)) url.port = null;
              return url;
            }
            buffer = "";
            if (url.scheme === "file") {
              state = "file";
            } else if (isSpecialScheme(url.scheme) && base && base.scheme === url.scheme) {
              state = "special relative or authority";
            } else if (isSpecialScheme(url.scheme)) {
              state = "special authority slashes";
            } else if (chAt(pointer + 1) === 0x2f) {
              state = "path or authority";
              pointer++;
            } else {
              url.opaquePath = true;
              url.path = "";
              state = "opaque path";
            }
          } else if (!stateOverride) {
            buffer = "";
            state = "no scheme";
            pointer = -1;
          } else {
            return null;
          }
          break;

        case "no scheme":
          if (base === null || (base.opaquePath && c !== 0x23)) {
            return null;
          } else if (base.opaquePath && c === 0x23) {
            url.scheme = base.scheme;
            url.path = base.path;
            url.opaquePath = true;
            url.query = base.query;
            url.fragment = "";
            state = "fragment";
          } else if (base.scheme !== "file") {
            state = "relative";
            pointer--;
          } else {
            state = "file";
            pointer--;
          }
          break;

        case "special relative or authority":
          if (c === 0x2f && chAt(pointer + 1) === 0x2f) {
            state = "special authority ignore slashes";
            pointer++;
          } else {
            state = "relative";
            pointer--;
          }
          break;

        case "path or authority":
          if (c === 0x2f) {
            state = "authority";
          } else {
            state = "path";
            pointer--;
          }
          break;

        case "relative":
          url.scheme = base.scheme;
          if (c === 0x2f) {
            state = "relative slash";
          } else if (isSpecialScheme(url.scheme) && c === 0x5c) {
            state = "relative slash";
          } else {
            url.username = base.username;
            url.password = base.password;
            url.host = base.host;
            url.port = base.port;
            url.path = apply(arraySlice, base.path, [0]);
            url.opaquePath = false;
            url.query = base.query;
            if (c === 0x3f) {
              url.query = "";
              state = "query";
            } else if (c === 0x23) {
              url.fragment = "";
              state = "fragment";
            } else if (c >= 0) {
              url.query = null;
              shortenPath(url);
              state = "path";
              pointer--;
            }
          }
          break;

        case "relative slash":
          if (isSpecialScheme(url.scheme) && (c === 0x2f || c === 0x5c)) {
            state = "special authority ignore slashes";
          } else if (c === 0x2f) {
            state = "authority";
          } else {
            url.username = base.username;
            url.password = base.password;
            url.host = base.host;
            url.port = base.port;
            state = "path";
            pointer--;
          }
          break;

        case "special authority slashes":
          if (c === 0x2f && chAt(pointer + 1) === 0x2f) {
            state = "special authority ignore slashes";
            pointer++;
          } else {
            state = "special authority ignore slashes";
            pointer--;
          }
          break;

        case "special authority ignore slashes":
          if (c !== 0x2f && c !== 0x5c) {
            state = "authority";
            pointer--;
          }
          break;

        case "authority":
          if (c === 0x40) {
            if (atSignSeen) buffer = "%40" + buffer;
            atSignSeen = true;
            for (let i = 0; i < buffer.length; i++) {
              const cp = apply(stringCodePointAt, buffer, [i]);
              if (cp > 0xffff) i++;
              if (cp === 0x3a && !passwordTokenSeen) {
                passwordTokenSeen = true;
                continue;
              }
              const encoded = utf8PercentEncodeString(fromCodePoint(cp), inUserinfoSet);
              if (passwordTokenSeen) url.password += encoded;
              else url.username += encoded;
            }
            buffer = "";
          } else if (
            c < 0 ||
            c === 0x2f ||
            c === 0x3f ||
            c === 0x23 ||
            (isSpecialScheme(url.scheme) && c === 0x5c)
          ) {
            if (atSignSeen && buffer === "") return null;
            pointer -= buffer.length + 1;
            buffer = "";
            state = "host";
          } else {
            buffer += fromCharCode(c);
          }
          break;

        case "host":
        case "hostname":
          if (stateOverride && url.scheme === "file") {
            pointer--;
            state = "file host";
          } else if (c === 0x3a && !insideBrackets) {
            if (buffer === "") return null;
            if (stateOverride === "hostname") return url;
            const host = parseHost(buffer, !isSpecialScheme(url.scheme));
            if (host === null) return null;
            url.host = host;
            buffer = "";
            state = "port";
          } else if (
            c < 0 ||
            c === 0x2f ||
            c === 0x3f ||
            c === 0x23 ||
            (isSpecialScheme(url.scheme) && c === 0x5c)
          ) {
            pointer--;
            if (isSpecialScheme(url.scheme) && buffer === "") return null;
            if (stateOverride && buffer === "" && (url.username !== "" || url.password !== "" || url.port !== null)) {
              return url;
            }
            const host = parseHost(buffer, !isSpecialScheme(url.scheme));
            if (host === null) return null;
            url.host = host;
            buffer = "";
            state = "path start";
            if (stateOverride) return url;
          } else {
            if (c === 0x5b) insideBrackets = true;
            if (c === 0x5d) insideBrackets = false;
            buffer += fromCharCode(c);
          }
          break;

        case "port":
          if (c >= 0 && isAsciiDigit(c)) {
            buffer += fromCharCode(c);
          } else if (
            c < 0 ||
            c === 0x2f ||
            c === 0x3f ||
            c === 0x23 ||
            (isSpecialScheme(url.scheme) && c === 0x5c) ||
            stateOverride
          ) {
            if (buffer !== "") {
              const p = parsePort(buffer, url.scheme);
              if (!p.ok) return null;
              url.port = p.port;
              buffer = "";
            }
            if (stateOverride) return url;
            state = "path start";
            pointer--;
          } else {
            return null;
          }
          break;

        case "file":
          url.scheme = "file";
          url.host = { kind: "domain", value: "" };
          if (c === 0x2f || c === 0x5c) {
            state = "file slash";
          } else if (base && base.scheme === "file") {
            url.host = base.host;
            url.path = apply(arraySlice, base.path, [0]);
            url.opaquePath = false;
            url.query = base.query;
            if (c === 0x3f) {
              url.query = "";
              state = "query";
            } else if (c === 0x23) {
              url.fragment = "";
              state = "fragment";
            } else if (c >= 0) {
              url.query = null;
              const rem = apply(stringSlice, input, [pointer]);
              const startsDrive =
                rem.length >= 2 &&
                isWindowsDriveLetter(apply(stringSlice, rem, [0, 2])) &&
                (rem.length === 2 ||
                  rem[2] === "/" ||
                  rem[2] === "\\" ||
                  rem[2] === "?" ||
                  rem[2] === "#");
              if (!startsDrive) shortenPath(url);
              else url.path = [];
              state = "path";
              pointer--;
            }
          } else {
            state = "path";
            pointer--;
          }
          break;

        case "file slash":
          if (c === 0x2f || c === 0x5c) {
            state = "file host";
          } else {
            if (base && base.scheme === "file") {
              url.host = base.host;
              const rem = apply(stringSlice, input, [pointer]);
              const startsDrive =
                rem.length >= 2 &&
                isWindowsDriveLetter(apply(stringSlice, rem, [0, 2])) &&
                (rem.length === 2 ||
                  rem[2] === "/" ||
                  rem[2] === "\\" ||
                  rem[2] === "?" ||
                  rem[2] === "#");
              if (!startsDrive && base.path.length > 0 && isNormalizedWindowsDriveLetter(base.path[0])) {
                apply(arrayPush, url.path, [base.path[0]]);
              }
            }
            state = "path";
            pointer--;
          }
          break;

        case "file host":
          if (c < 0 || c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
            pointer--;
            if (!stateOverride && isWindowsDriveLetter(buffer)) {
              state = "path";
            } else if (buffer === "") {
              url.host = { kind: "domain", value: "" };
              if (stateOverride) return url;
              state = "path start";
            } else {
              const host = parseHost(buffer, false);
              if (host === null) return null;
              url.host = host.kind === "domain" && host.value === "localhost" ? { kind: "domain", value: "" } : host;
              if (stateOverride) return url;
              buffer = "";
              state = "path start";
            }
          } else {
            buffer += fromCharCode(c);
          }
          break;

        case "path start":
          if (isSpecialScheme(url.scheme)) {
            state = "path";
            if (c !== 0x2f && c !== 0x5c) pointer--;
          } else if (!stateOverride && c === 0x3f) {
            url.query = "";
            state = "query";
          } else if (!stateOverride && c === 0x23) {
            url.fragment = "";
            state = "fragment";
          } else if (c >= 0) {
            state = "path";
            if (c !== 0x2f) pointer--;
          } else if (stateOverride && url.host === null) {
            apply(arrayPush, url.path, [""]);
          }
          break;

        case "path":
          if (
            c < 0 ||
            c === 0x2f ||
            (isSpecialScheme(url.scheme) && c === 0x5c) ||
            (!stateOverride && (c === 0x3f || c === 0x23))
          ) {
            if (isDoubleDot(buffer)) {
              shortenPath(url);
              if (c !== 0x2f && !(isSpecialScheme(url.scheme) && c === 0x5c)) {
                apply(arrayPush, url.path, [""]);
              }
            } else if (isSingleDot(buffer) && c !== 0x2f && !(isSpecialScheme(url.scheme) && c === 0x5c)) {
              apply(arrayPush, url.path, [""]);
            } else if (!isSingleDot(buffer)) {
              if (url.scheme === "file" && url.path.length === 0 && isWindowsDriveLetter(buffer)) {
                buffer = buffer[0] + ":";
              }
              apply(arrayPush, url.path, [buffer]);
            }
            buffer = "";
            if (c === 0x3f) {
              url.query = "";
              state = "query";
            }
            if (c === 0x23) {
              url.fragment = "";
              state = "fragment";
            }
          } else {
            const cp = apply(stringCodePointAt, input, [pointer]);
            if (cp > 0xffff) pointer++;
            buffer += utf8PercentEncodeString(fromCodePoint(cp), inPathSet);
          }
          break;

        case "opaque path":
          if (c === 0x3f) {
            url.query = "";
            state = "query";
          } else if (c === 0x23) {
            url.fragment = "";
            state = "fragment";
          } else if (c >= 0) {
            const cp = apply(stringCodePointAt, input, [pointer]);
            if (cp > 0xffff) pointer++;
            url.path += utf8PercentEncodeString(fromCodePoint(cp), inC0Set);
          }
          break;

        case "query":
          if (!stateOverride && c === 0x23) {
            url.query += utf8PercentEncodeString(buffer, isSpecialScheme(url.scheme) ? inSpecialQuerySet : inQuerySet);
            buffer = "";
            url.fragment = "";
            state = "fragment";
          } else if (c < 0) {
            url.query += utf8PercentEncodeString(buffer, isSpecialScheme(url.scheme) ? inSpecialQuerySet : inQuerySet);
            buffer = "";
          } else {
            buffer += fromCharCode(c);
          }
          break;

        case "fragment":
          if (c >= 0) {
            const cp = apply(stringCodePointAt, input, [pointer]);
            if (cp > 0xffff) pointer++;
            url.fragment += utf8PercentEncodeString(fromCodePoint(cp), inFragmentSet);
          }
          break;
      }
      pointer++;
    }
    return url;
  };

  const serializePath = (rec) => {
    if (rec.opaquePath) return rec.path;
    if (rec.path.length === 0) return "";
    let out = "";
    for (let i = 0; i < rec.path.length; i++) {
      out += "/" + rec.path[i];
    }
    return out;
  };

  const serializeURL = (rec, excludeFragment = false) => {
    let out = rec.scheme + ":";
    if (rec.host !== null) {
      out += "//";
      if (rec.username !== "" || rec.password !== "") {
        out += rec.username;
        if (rec.password !== "") out += ":" + rec.password;
        out += "@";
      }
      out += serializeHost(rec.host);
      if (rec.port !== null) out += ":" + rec.port;
    } else if (!rec.opaquePath && rec.path.length > 1 && rec.path[0] === "") {
      out += "/.";
    }
    out += serializePath(rec);
    if (rec.query !== null) out += "?" + rec.query;
    if (!excludeFragment && rec.fragment !== null) out += "#" + rec.fragment;
    return out;
  };

  const serializeOrigin = (rec) => {
    if (rec.scheme === "http" || rec.scheme === "https" || rec.scheme === "ws" || rec.scheme === "wss" || rec.scheme === "ftp") {
      let out = rec.scheme + "://" + serializeHost(rec.host);
      if (rec.port !== null) out += ":" + rec.port;
      return out;
    }
    return "null";
  };

  const parseQueryString = (str) => {
    const list = [];
    if (!str) return list;
    const s = apply(stringStartsWith, str, ["?"]) ? apply(stringSlice, str, [1]) : str;
    if (!s) return list;
    const seqs = apply(stringSplit, s, ["&"]);
    for (let i = 0; i < seqs.length; i++) {
      const part = seqs[i];
      if (part === "") continue;
      const eq = apply(stringIndexOf, part, ["="]);
      let name;
      let val;
      if (eq < 0) {
        name = part;
        val = "";
      } else {
        name = apply(stringSlice, part, [0, eq]);
        val = apply(stringSlice, part, [eq + 1]);
      }
      apply(arrayPush, list, [[percentDecodeString(name, true), percentDecodeString(val, true)]]);
    }
    return list;
  };

  const serializeQueryList = (list) => {
    const parts = [];
    for (let i = 0; i < list.length; i++) {
      const pair = list[i];
      apply(arrayPush, parts, [
        utf8PercentEncodeString(pair[0], inFormSet, true) + "=" + utf8PercentEncodeString(pair[1], inFormSet, true),
      ]);
    }
    return apply(arrayJoin, parts, ["&"]);
  };

  const paramsState = new SafeWeakMap();
  const urlState = new SafeWeakMap();

  const makeParamsIterator = (list, kind) => {
    let idx = 0;
    return {
      next() {
        if (idx >= list.length) return { value: undefined, done: true };
        const pair = list[idx++];
        if (kind === "key") return { value: pair[0], done: false };
        if (kind === "value") return { value: pair[1], done: false };
        return { value: [pair[0], pair[1]], done: false };
      },
      [iteratorSym]() {
        return this;
      },
    };
  };

  class URLSearchParams {
    constructor(init = "") {
      let list = [];
      if (init === undefined || init === null || init === "") {
        list = [];
      } else if (typeof init === "string") {
        list = parseQueryString(init);
      } else if (typeof init === "object") {
        const existing = apply(weakMapGet, paramsState, [init]);
        if (existing) {
          for (let i = 0; i < existing.list.length; i++) {
            apply(arrayPush, list, [[existing.list[i][0], existing.list[i][1]]]);
          }
        } else if (typeof init[iteratorSym] === "function") {
          const iter = init[iteratorSym]();
          while (true) {
            const step = iter.next();
            if (step.done) break;
            const pair = step.value;
            if (!pair || typeof pair !== "object" || typeof pair[iteratorSym] !== "function") {
              throw new SafeTypeError("URLSearchParams: sequence entry must be an iterable pair");
            }
            const pIter = pair[iteratorSym]();
            const a = pIter.next();
            const b = a.done ? { done: true } : pIter.next();
            const c = b.done ? { done: true } : pIter.next();
            if (a.done || b.done || !c.done) {
              throw new SafeTypeError("URLSearchParams: sequence entry must have exactly 2 elements");
            }
            apply(arrayPush, list, [[SafeString(a.value), SafeString(b.value)]]);
          }
        } else {
          const ks = objectKeys(init);
          for (let i = 0; i < ks.length; i++) {
            const k = ks[i];
            apply(arrayPush, list, [[SafeString(k), SafeString(init[k])]]);
          }
        }
      } else {
        list = parseQueryString(SafeString(init));
      }
      apply(weakMapSet, paramsState, [this, { list, url: null }]);
    }

    #update() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s || !s.url) return;
      const serialized = serializeQueryList(s.list);
      s.url.query = serialized === "" ? null : serialized;
    }

    get size() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.list.length;
    }

    append(name, value) {
      if (arguments.length < 2) throw new SafeTypeError("URLSearchParams.append requires 2 arguments");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      apply(arrayPush, s.list, [[SafeString(name), SafeString(value)]]);
      this.#update();
    }

    delete(name, value = undefined) {
      if (arguments.length < 1) throw new SafeTypeError("URLSearchParams.delete requires at least 1 argument");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      const k = SafeString(name);
      const hasVal = value !== undefined;
      const v = hasVal ? SafeString(value) : "";
      for (let i = s.list.length - 1; i >= 0; i--) {
        if (s.list[i][0] === k && (!hasVal || s.list[i][1] === v)) {
          apply(arraySplice, s.list, [i, 1]);
        }
      }
      this.#update();
    }

    get(name) {
      if (arguments.length < 1) throw new SafeTypeError("URLSearchParams.get requires 1 argument");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      const k = SafeString(name);
      for (let i = 0; i < s.list.length; i++) {
        if (s.list[i][0] === k) return s.list[i][1];
      }
      return null;
    }

    getAll(name) {
      if (arguments.length < 1) throw new SafeTypeError("URLSearchParams.getAll requires 1 argument");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      const k = SafeString(name);
      const out = [];
      for (let i = 0; i < s.list.length; i++) {
        if (s.list[i][0] === k) apply(arrayPush, out, [s.list[i][1]]);
      }
      return out;
    }

    has(name, value = undefined) {
      if (arguments.length < 1) throw new SafeTypeError("URLSearchParams.has requires at least 1 argument");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      const k = SafeString(name);
      const hasVal = value !== undefined;
      const v = hasVal ? SafeString(value) : "";
      for (let i = 0; i < s.list.length; i++) {
        if (s.list[i][0] === k && (!hasVal || s.list[i][1] === v)) return true;
      }
      return false;
    }

    set(name, value) {
      if (arguments.length < 2) throw new SafeTypeError("URLSearchParams.set requires 2 arguments");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      const k = SafeString(name);
      const v = SafeString(value);
      let found = false;
      for (let i = 0; i < s.list.length; i++) {
        if (s.list[i][0] === k) {
          if (!found) {
            s.list[i][1] = v;
            found = true;
          } else {
            apply(arraySplice, s.list, [i, 1]);
            i--;
          }
        }
      }
      if (!found) apply(arrayPush, s.list, [[k, v]]);
      this.#update();
    }

    sort() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      // Stable sort by UTF-16 code unit order of key.
      apply(arraySort, s.list, [(a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)]);
      this.#update();
    }

    forEach(callback, thisArg = undefined) {
      if (typeof callback !== "function") throw new SafeTypeError("URLSearchParams.forEach: callback must be a function");
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      for (let i = 0; i < s.list.length; i++) {
        apply(callback, thisArg, [s.list[i][1], s.list[i][0], this]);
      }
    }

    entries() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return makeParamsIterator(s.list, "entry");
    }
    keys() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return makeParamsIterator(s.list, "key");
    }
    values() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return makeParamsIterator(s.list, "value");
    }
    [iteratorSym]() {
      return this.entries();
    }

    toString() {
      const s = apply(weakMapGet, paramsState, [this]);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return serializeQueryList(s.list);
    }

    get [toStringTag]() {
      return "URLSearchParams";
    }
  }

  const syncSearchParams = (entry) => {
    if (!entry.params) return;
    const ps = apply(weakMapGet, paramsState, [entry.params]);
    ps.list = parseQueryString(entry.rec.query || "");
  };

  class URL {
    constructor(url, base = undefined) {
      if (arguments.length < 1) throw new SafeTypeError("URL constructor requires at least 1 argument");
      let baseRec = null;
      if (base !== undefined) {
        baseRec = basicURLParse(SafeString(base));
        if (baseRec === null) throw new SafeTypeError(`Invalid base URL: ${SafeString(base)}`);
      }
      const rec = basicURLParse(SafeString(url), baseRec);
      if (rec === null) throw new SafeTypeError(`Invalid URL: ${SafeString(url)}`);
      apply(weakMapSet, urlState, [this, { rec, params: null }]);
    }

    static canParse(url, base = undefined) {
      if (arguments.length < 1) throw new SafeTypeError("URL.canParse requires at least 1 argument");
      let baseRec = null;
      if (base !== undefined) {
        baseRec = basicURLParse(SafeString(base));
        if (baseRec === null) return false;
      }
      return basicURLParse(SafeString(url), baseRec) !== null;
    }

    static parse(url, base = undefined) {
      if (arguments.length < 1) throw new SafeTypeError("URL.parse requires at least 1 argument");
      try {
        return new URL(url, base);
      } catch {
        return null;
      }
    }

    get href() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return serializeURL(e.rec);
    }
    set href(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      const rec = basicURLParse(SafeString(val));
      if (rec === null) throw new SafeTypeError(`Invalid URL: ${SafeString(val)}`);
      e.rec = rec;
      if (e.params) {
        const ps = apply(weakMapGet, paramsState, [e.params]);
        ps.url = rec;
        syncSearchParams(e);
      }
    }

    get origin() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return serializeOrigin(e.rec);
    }

    get protocol() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.scheme + ":";
    }
    set protocol(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      basicURLParse(SafeString(val) + ":", null, e.rec, "scheme start");
    }

    get username() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.username;
    }
    set username(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.host === null || e.rec.host.value === "" || e.rec.scheme === "file") return;
      e.rec.username = utf8PercentEncodeString(SafeString(val), inUserinfoSet);
    }

    get password() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.password;
    }
    set password(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.host === null || e.rec.host.value === "" || e.rec.scheme === "file") return;
      e.rec.password = utf8PercentEncodeString(SafeString(val), inUserinfoSet);
    }

    get host() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.host === null) return "";
      const h = serializeHost(e.rec.host);
      return e.rec.port === null ? h : h + ":" + e.rec.port;
    }
    set host(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.opaquePath) return;
      const copy = copyRecord(e.rec);
      if (basicURLParse(SafeString(val), null, copy, "host") !== null) {
        e.rec = copy;
        if (e.params) apply(weakMapGet, paramsState, [e.params]).url = copy;
      }
    }

    get hostname() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return serializeHost(e.rec.host);
    }
    set hostname(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.opaquePath) return;
      const copy = copyRecord(e.rec);
      if (basicURLParse(SafeString(val), null, copy, "hostname") !== null) {
        e.rec = copy;
        if (e.params) apply(weakMapGet, paramsState, [e.params]).url = copy;
      }
    }

    get port() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.port === null ? "" : SafeString(e.rec.port);
    }
    set port(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.host === null || e.rec.host.value === "" || e.rec.scheme === "file") return;
      const s = SafeString(val);
      if (s === "") {
        e.rec.port = null;
        return;
      }
      const copy = copyRecord(e.rec);
      if (basicURLParse(s, null, copy, "port") !== null) {
        e.rec = copy;
        if (e.params) apply(weakMapGet, paramsState, [e.params]).url = copy;
      }
    }

    get pathname() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return serializePath(e.rec);
    }
    set pathname(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.rec.opaquePath) return;
      e.rec.path = [];
      basicURLParse(SafeString(val), null, e.rec, "path start");
    }

    get search() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.query === null || e.rec.query === "" ? "" : "?" + e.rec.query;
    }
    set search(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      const s = SafeString(val);
      if (s === "") {
        e.rec.query = null;
        syncSearchParams(e);
        return;
      }
      const stripped = apply(stringStartsWith, s, ["?"]) ? apply(stringSlice, s, [1]) : s;
      e.rec.query = "";
      basicURLParse(stripped, null, e.rec, "query");
      syncSearchParams(e);
    }

    get searchParams() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      if (e.params === null) {
        const sp = new URLSearchParams(e.rec.query || "");
        apply(weakMapGet, paramsState, [sp]).url = e.rec;
        e.params = sp;
      }
      return e.params;
    }

    get hash() {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      return e.rec.fragment === null || e.rec.fragment === "" ? "" : "#" + e.rec.fragment;
    }
    set hash(val) {
      const e = apply(weakMapGet, urlState, [this]);
      if (!e) throw new SafeTypeError("Illegal invocation");
      const s = SafeString(val);
      if (s === "") {
        e.rec.fragment = null;
        return;
      }
      const stripped = apply(stringStartsWith, s, ["#"]) ? apply(stringSlice, s, [1]) : s;
      e.rec.fragment = "";
      basicURLParse(stripped, null, e.rec, "fragment");
    }

    toString() {
      return this.href;
    }
    toJSON() {
      return this.href;
    }
    get [toStringTag]() {
      return "URL";
    }
  }

  defineWeb("URLSearchParams", URLSearchParams);
  defineWeb("URL", URL);

  registerClass(URLSearchParams);
  registerClass(URL);
})();
