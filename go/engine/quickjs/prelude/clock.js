// Time sources for Date and performance. Go registers __qjsNow only when
// quickjs.Config.Clock is set. Then this script swaps the Date global for
// a wrapper that reads the clock for Date.now(), new Date() and Date(),
// and passes every other call to the native Date, whose prototype it
// shares. Without a Clock, Date and performance stay native. Either way
// the Date global is locked, and lockdown.js freezes Date and
// Date.prototype. misc.js and events.js read P.perfNow and P.timeOrigin.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    raw,
    defineWeb,
    defineProperty,
    getOwnPropertyDescriptor,
    ownKeys,
    apply,
    construct,
    stringIndexOf,
    stringSlice,
    SafeDate,
  } = P;

  if (typeof raw.Now !== "function") {
    const perf = g.performance;
    P.perfNow = perf && typeof perf.now === "function" ? perf.now.bind(perf) : () => 0;
    // quickjs-ng's own timeOrigin counts from an arbitrary monotonic
    // start, not the Unix epoch, so derive the epoch time from Date.
    P.timeOrigin = SafeDate.now() - P.perfNow();
    defineWeb("Date", SafeDate);
    return;
  }

  // read sets nowMs to the clock's whole Unix milliseconds, rounded down,
  // and nowNs to the nanoseconds past that millisecond.
  let nowMs = 0;
  let nowNs = 0;
  const read = () => {
    const s = raw.Now("");
    const sp = apply(stringIndexOf, s, [" "]);
    nowMs = +apply(stringSlice, s, [0, sp]);
    nowNs = +apply(stringSlice, s, [sp + 1]);
  };

  read();
  const originMs = nowMs;
  const originNs = nowNs;
  P.timeOrigin = originMs + originNs / 1e6;
  // Subtracting the parts before adding them keeps sub-microsecond
  // precision that a float64 of Unix milliseconds would lose.
  P.perfNow = () => {
    read();
    const d = nowMs - originMs + (nowNs - originNs) / 1e6;
    return d > 0 ? d : 0;
  };

  const nativeToString = SafeDate.prototype.toString;
  // Date(...) without new returns a string; new Date() reads the clock.
  // Any other construction, subclasses included through new.target, goes
  // to the native constructor unchanged.
  const ClockDate = function Date() {
    if (new.target === undefined) {
      read();
      return apply(nativeToString, new SafeDate(nowMs), []);
    }
    if (arguments.length === 0) {
      read();
      return construct(SafeDate, [nowMs], new.target);
    }
    return construct(SafeDate, arguments, new.target);
  };
  defineProperty(ClockDate, "length", { value: 7, writable: false, enumerable: false, configurable: true });
  defineProperty(ClockDate, "prototype", {
    value: SafeDate.prototype,
    writable: false,
    enumerable: false,
    configurable: false,
  });
  const statics = ownKeys(SafeDate);
  for (let i = 0; i < statics.length; i++) {
    const k = statics[i];
    if (k === "length" || k === "name" || k === "prototype") continue;
    defineProperty(ClockDate, k, getOwnPropertyDescriptor(SafeDate, k));
  }
  // A method, like the native one: named "now" and not a constructor.
  const { now } = {
    now() {
      read();
      return nowMs;
    },
  };
  defineProperty(ClockDate, "now", { value: now, writable: true, enumerable: false, configurable: true });
  defineProperty(SafeDate.prototype, "constructor", {
    value: ClockDate,
    writable: true,
    enumerable: false,
    configurable: true,
  });
  defineWeb("Date", ClockDate);
})();
