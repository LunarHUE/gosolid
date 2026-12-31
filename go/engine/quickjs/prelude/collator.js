// Intl.Collator, backed by quickjs.Config.Collator. Go runs this script only
// when one is set. misc.js's localeCompare finds the class on globalThis.Intl.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    stringify,
    parse,
    apply,
    construct,
    assign,
    defineProperty,
    defineProperties,
    onReset,
    registerClass,
    arrayPush,
    stringSlice,
    stringToWellFormed,
    mapGet,
    mapSet,
    SafeMap,
    SafeWeakMap,
    SafeTypeError,
    SafeRangeError,
    toStringTag,
  } = P;
  const SafeObject = Object;
  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;

  const take = (name) => {
    const fn = g[name];
    delete g[name];
    return fn;
  };
  const hostOptions = take("__qjsCollatorOptions");
  const hostSupported = take("__qjsCollatorSupported");
  const hostCompare = take("__qjsCollatorCompare");

  // A reply is "+" then JSON, or "R" then a RangeError message.
  const unwrap = (reply) => {
    const body = apply(stringSlice, reply, [1]);
    if (reply[0] === "R") throw new SafeRangeError(body);
    return body;
  };

  const localeList = (locales) => {
    if (locales === undefined) return [];
    if (typeof locales === "string") return [locales];
    if (locales === null) throw new SafeTypeError("Cannot convert null to object");
    const Locale = g.Intl && g.Intl.Locale;
    if (typeof Locale === "function" && locales instanceof Locale) return [`${locales}`];
    const list = SafeObject(locales);
    const len = +list.length;
    const out = [];
    for (let i = 0; i < len; i++) {
      if (!(i in list)) continue;
      const tag = list[i];
      if (typeof tag !== "string" && (typeof tag !== "object" || tag === null)) {
        throw new SafeTypeError("Language ID should be string or object.");
      }
      apply(arrayPush, out, [`${tag}`]);
    }
    return out;
  };

  const stringOption = (options, name, allowed) => {
    const value = options[name];
    if (value === undefined) return undefined;
    const s = `${value}`;
    for (let i = 0; i < allowed.length; i++) {
      if (allowed[i] === s) return s;
    }
    throw new SafeRangeError(`Value ${s} out of range for Intl.Collator options property ${name}`);
  };
  const booleanOption = (options, name) => {
    const value = options[name];
    return value === undefined ? undefined : !!value;
  };
  const collationType = /^[a-z0-9]{3,8}(?:-[a-z0-9]{3,8})*$/i;
  const collationOption = (options) => {
    const value = options.collation;
    if (value === undefined) return undefined;
    const s = `${value}`;
    if (!collationType.test(s)) throw new SafeRangeError(`Invalid collation : ${s}`);
    return s;
  };
  const matchers = ["lookup", "best fit"];

  // localeCompare makes a Collator per call, so a sort asks for the same
  // options many times. This maps each request to its { config, resolved }.
  const maxResolved = 64;
  let resolvedCount = 0;
  let resolvedByRequest = new SafeMap();
  const clearResolved = () => {
    resolvedCount = 0;
    resolvedByRequest = new SafeMap();
  };
  onReset(clearResolved);

  const resolve = (locales, options) => {
    const list = localeList(locales);
    if (options === null) throw new SafeTypeError("Cannot convert null to object");
    const from = options === undefined ? { __proto__: null } : SafeObject(options);
    // ECMA-402 fixes the order these are read in.
    const usage = stringOption(from, "usage", ["sort", "search"]);
    stringOption(from, "localeMatcher", matchers);
    const collation = collationOption(from);
    const numeric = booleanOption(from, "numeric");
    const caseFirst = stringOption(from, "caseFirst", ["upper", "lower", "false"]);
    const sensitivity = stringOption(from, "sensitivity", ["base", "accent", "case", "variant"]);
    const ignorePunctuation = booleanOption(from, "ignorePunctuation");
    const request = stringify({
      locales: list,
      options: { usage, collation, numeric, caseFirst, sensitivity, ignorePunctuation },
    });
    let state = apply(mapGet, resolvedByRequest, [request]);
    if (state === undefined) {
      const config = unwrap(hostOptions(request));
      state = { config, resolved: parse(config) };
      if (resolvedCount >= maxResolved) clearResolved();
      resolvedCount++;
      apply(mapSet, resolvedByRequest, [request, state]);
    }
    return state;
  };

  const states = new SafeWeakMap();
  const stateOf = (collator, method) => {
    const state = apply(weakMapGet, states, [collator]);
    if (state === undefined) {
      throw new SafeTypeError(`Method Intl.Collator.prototype.${method} called on incompatible receiver`);
    }
    return state;
  };

  const compareStrings = (config, x, y) => {
    let a = `${x}`;
    let b = `${y}`;
    if (a === b) return 0;
    // Go counts UTF-16 units to split the two, which lone surrogates break.
    a = apply(stringToWellFormed, a, []);
    b = apply(stringToWellFormed, b, []);
    return +hostCompare(`${config}\n${a.length}\n${a}${b}`);
  };

  const Collator = function Collator() {
    const collator = construct(SafeObject, [], new.target || Collator);
    const { config, resolved } = resolve(arguments[0], arguments[1]);
    apply(weakMapSet, states, [collator, { config, resolved, compare: undefined }]);
    return collator;
  };

  const methods = {
    get compare() {
      const state = stateOf(this, "compare");
      if (state.compare === undefined) {
        const { config } = state;
        state.compare = (x, y) => compareStrings(config, x, y);
        defineProperty(state.compare, "name", { value: "", configurable: true });
      }
      return state.compare;
    },
    resolvedOptions() {
      return assign({}, stateOf(this, "resolvedOptions").resolved);
    },
  };
  const hidden = (value) => ({ value, writable: true, enumerable: false, configurable: true });
  defineProperties(Collator.prototype, {
    compare: { get: P.getOwnPropertyDescriptor(methods, "compare").get, enumerable: false, configurable: true },
    resolvedOptions: hidden(methods.resolvedOptions),
    [toStringTag]: { value: "Intl.Collator", writable: false, enumerable: false, configurable: true },
  });
  const statics = {
    supportedLocalesOf(locales) {
      const list = localeList(locales);
      const options = arguments[1];
      if (options === null) throw new SafeTypeError("Cannot convert null to object");
      if (options !== undefined) stringOption(SafeObject(options), "localeMatcher", matchers);
      return parse(unwrap(hostSupported(stringify(list))));
    },
  };
  defineProperty(Collator, "supportedLocalesOf", hidden(statics.supportedLocalesOf));
  registerClass(Collator);

  // gosolid-intl adds its constructors to this object when the bundle loads,
  // so it stays writable until Go freezes it after that.
  if (g.Intl === undefined) {
    const intl = {};
    defineProperty(intl, toStringTag, { value: "Intl", writable: false, enumerable: false, configurable: true });
    defineProperty(g, "Intl", hidden(intl));
  }
  defineProperty(g.Intl, "Collator", hidden(Collator));
})();
