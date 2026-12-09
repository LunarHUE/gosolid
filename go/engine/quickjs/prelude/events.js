// Event, CustomEvent, EventTarget, AbortSignal and AbortController.
(() => {
  "use strict";
  const g = globalThis;
  const P = g.__qjsPrelude;
  const {
    defineWeb,
    defineProperty,
    registerClass,
    scheduleOnce,
    apply,
    arrayPush,
    arraySlice,
    mapGet,
    mapSet,
    mapDelete,
    weakRefDeref,
    numberIsFinite,
    SafeMap,
    SafeWeakMap,
    SafeWeakRef,
    SafeString,
    SafeBoolean,
    SafeTypeError,
    SafeDOMException,
    consoleObj,
    toStringTag,
  } = P;

  const nativePerfNow = g.performance && typeof g.performance.now === "function" ? g.performance.now.bind(g.performance) : () => 0;
  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;
  const weakMapHas = WeakMap.prototype.has;
  const arraySplice = Array.prototype.splice;
  const SafeNumber = P.SafeNumber;

  // Internal state maps keep Event/AbortSignal dispatch private without leaking
  // mutable symbols on instances.
  const eventState = new SafeWeakMap();
  const signalInternals = new SafeWeakMap();
  const internalToken = {};

  const getEventState = (obj) => apply(weakMapGet, eventState, [obj]);
  const setEventState = (obj, val) => apply(weakMapSet, eventState, [obj, val]);
  const getSignalState = (obj) => apply(weakMapGet, signalInternals, [obj]);
  const setSignalState = (obj, val) => apply(weakMapSet, signalInternals, [obj, val]);
  const hasSignalState = (obj) => apply(weakMapHas, signalInternals, [obj]);

  class Event {
    static NONE = 0;
    static CAPTURING_PHASE = 1;
    static AT_TARGET = 2;
    static BUBBLING_PHASE = 3;

    constructor(type, init = undefined) {
      if (arguments.length < 1) {
        throw new SafeTypeError("Event constructor requires at least 1 argument");
      }
      const opts = init && typeof init === "object" ? init : null;
      setEventState(this, {
        type: SafeString(type),
        bubbles: opts ? SafeBoolean(opts.bubbles) : false,
        cancelable: opts ? SafeBoolean(opts.cancelable) : false,
        composed: opts ? SafeBoolean(opts.composed) : false,
        defaultPrevented: false,
        target: null,
        currentTarget: null,
        eventPhase: 0,
        stopPropagation: false,
        stopImmediatePropagation: false,
        timeStamp: nativePerfNow(),
        isTrusted: false,
      });
    }

    get type() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.type;
    }
    get bubbles() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.bubbles;
    }
    get cancelable() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.cancelable;
    }
    get composed() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.composed;
    }
    get defaultPrevented() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.defaultPrevented;
    }
    get target() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.target;
    }
    get srcElement() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.target;
    }
    get currentTarget() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.currentTarget;
    }
    get eventPhase() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.eventPhase;
    }
    get timeStamp() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.timeStamp;
    }
    get isTrusted() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.isTrusted;
    }
    get cancelBubble() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.stopPropagation;
    }
    set cancelBubble(v) {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      if (v) s.stopPropagation = true;
    }
    get returnValue() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return !s.defaultPrevented;
    }
    set returnValue(v) {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      if (!v && s.cancelable) s.defaultPrevented = true;
    }

    preventDefault() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      if (s.cancelable) s.defaultPrevented = true;
    }
    stopPropagation() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      s.stopPropagation = true;
    }
    stopImmediatePropagation() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      s.stopPropagation = true;
      s.stopImmediatePropagation = true;
    }
    composedPath() {
      const s = getEventState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.currentTarget ? [s.currentTarget] : [];
    }
    get [toStringTag]() {
      return "Event";
    }
  }

  defineProperty(Event.prototype, "NONE", { value: 0, enumerable: true, writable: false, configurable: false });
  defineProperty(Event.prototype, "CAPTURING_PHASE", { value: 1, enumerable: true, writable: false, configurable: false });
  defineProperty(Event.prototype, "AT_TARGET", { value: 2, enumerable: true, writable: false, configurable: false });
  defineProperty(Event.prototype, "BUBBLING_PHASE", { value: 3, enumerable: true, writable: false, configurable: false });

  class CustomEvent extends Event {
    #detail;
    constructor(type, init = undefined) {
      super(type, init);
      this.#detail = init && typeof init === "object" && "detail" in init ? init.detail : null;
    }
    get detail() {
      return this.#detail;
    }
    get [toStringTag]() {
      return "CustomEvent";
    }
  }

  const parseCapture = (options) => {
    if (typeof options === "boolean") return options;
    if (options && typeof options === "object") return SafeBoolean(options.capture);
    return false;
  };

  class EventTarget {
    #listeners = new SafeMap();

    addEventListener(type, listener, options = undefined) {
      if (listener === null || listener === undefined) return;
      if (typeof listener !== "function" && typeof listener !== "object") {
        throw new SafeTypeError("EventTarget.addEventListener: listener must be a function or object");
      }
      const key = SafeString(type);
      const opts = typeof options === "object" && options !== null ? options : null;
      const capture = typeof options === "boolean" ? options : opts ? SafeBoolean(opts.capture) : false;
      const once = opts ? SafeBoolean(opts.once) : false;
      const signal = opts && opts.signal !== undefined ? opts.signal : null;
      if (signal !== null) {
        if (!hasSignalState(signal)) {
          throw new SafeTypeError("EventTarget.addEventListener: signal must be an AbortSignal");
        }
        if (signal.aborted) return;
      }

      let list = apply(mapGet, this.#listeners, [key]);
      if (!list) {
        list = [];
        apply(mapSet, this.#listeners, [key, list]);
      }
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (!entry.removed && entry.listener === listener && entry.capture === capture) {
          return;
        }
      }
      const entry = { listener, capture, once, removed: false, signal, abortHandler: null };
      if (signal !== null) {
        entry.abortHandler = () => {
          this.removeEventListener(key, listener, capture);
        };
        signal.addEventListener("abort", entry.abortHandler, { once: true });
      }
      apply(arrayPush, list, [entry]);
    }

    removeEventListener(type, listener, options = undefined) {
      if (listener === null || listener === undefined) return;
      const key = SafeString(type);
      const capture = parseCapture(options);
      const list = apply(mapGet, this.#listeners, [key]);
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (!entry.removed && entry.listener === listener && entry.capture === capture) {
          entry.removed = true;
          if (entry.signal && entry.abortHandler) {
            entry.signal.removeEventListener("abort", entry.abortHandler);
            entry.signal = null;
            entry.abortHandler = null;
          }
          apply(arraySplice, list, [i, 1]);
          if (list.length === 0) apply(mapDelete, this.#listeners, [key]);
          return;
        }
      }
    }

    dispatchEvent(event) {
      const s = getEventState(event);
      if (!s) {
        throw new SafeTypeError("EventTarget.dispatchEvent: argument must be an Event");
      }
      s.target = this;
      s.currentTarget = this;
      s.eventPhase = Event.AT_TARGET;
      s.stopPropagation = false;
      s.stopImmediatePropagation = false;

      const list = apply(mapGet, this.#listeners, [s.type]);
      if (list && list.length > 0) {
        const snapshot = apply(arraySlice, list, [0]);
        for (let i = 0; i < snapshot.length; i++) {
          const entry = snapshot[i];
          if (entry.removed) continue;
          if (entry.once) {
            this.removeEventListener(s.type, entry.listener, entry.capture);
          }
          try {
            if (typeof entry.listener === "function") {
              apply(entry.listener, this, [event]);
            } else if (typeof entry.listener.handleEvent === "function") {
              apply(entry.listener.handleEvent, entry.listener, [event]);
            }
          } catch (err) {
            consoleObj.error(err);
          }
          if (s.stopImmediatePropagation) break;
        }
      }
      s.currentTarget = null;
      s.eventPhase = Event.NONE;
      return !s.defaultPrevented;
    }

    get [toStringTag]() {
      return "EventTarget";
    }
  }

  const defaultAbortReason = () => new SafeDOMException("This operation was aborted", "AbortError");

  const triggerAbort = (signal, reason) => {
    const state = getSignalState(signal);
    if (!state || state.aborted) return;
    state.aborted = true;
    state.reason = reason === undefined ? defaultAbortReason() : reason;
    const ev = new Event("abort");
    signal.dispatchEvent(ev);

    // Propagate to dependent AbortSignal.any() signals via WeakRefs and prune.
    if (state.dependents !== null) {
      const deps = state.dependents;
      state.dependents = null;
      for (let i = 0; i < deps.length; i++) {
        const dep = apply(weakRefDeref, deps[i], []);
        if (dep) triggerAbort(dep, state.reason);
      }
    }
  };

  class AbortSignal extends EventTarget {
    #onabort = null;
    #onabortWrapper = null;

    constructor(token) {
      if (token !== internalToken) {
        throw new SafeTypeError("Illegal constructor");
      }
      super();
      setSignalState(this, {
        aborted: false,
        reason: undefined,
        dependents: null,
        sources: null,
      });
    }

    get aborted() {
      const s = getSignalState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.aborted;
    }
    get reason() {
      const s = getSignalState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      return s.reason;
    }
    get onabort() {
      return this.#onabort;
    }
    set onabort(fn) {
      if (this.#onabortWrapper !== null) {
        this.removeEventListener("abort", this.#onabortWrapper);
        this.#onabortWrapper = null;
      }
      if (typeof fn === "function") {
        this.#onabort = fn;
        this.#onabortWrapper = (ev) => apply(fn, this, [ev]);
        this.addEventListener("abort", this.#onabortWrapper);
      } else {
        this.#onabort = null;
      }
    }

    throwIfAborted() {
      const s = getSignalState(this);
      if (!s) throw new SafeTypeError("Illegal invocation");
      if (s.aborted) throw s.reason;
    }

    static abort(reason = undefined) {
      const sig = new AbortSignal(internalToken);
      const s = getSignalState(sig);
      s.aborted = true;
      s.reason = reason === undefined ? defaultAbortReason() : reason;
      return sig;
    }

    static timeout(milliseconds) {
      const ms = SafeNumber(milliseconds);
      if (!numberIsFinite(ms) || ms < 0) {
        throw new SafeTypeError("AbortSignal.timeout: milliseconds must be a non-negative finite number");
      }
      const sig = new AbortSignal(internalToken);
      scheduleOnce(() => {
        triggerAbort(sig, new SafeDOMException("The operation timed out.", "TimeoutError"));
      }, ms);
      return sig;
    }

    static any(signals) {
      if (signals === null || signals === undefined || typeof signals[P.iteratorSym] !== "function") {
        throw new SafeTypeError("AbortSignal.any: argument must be an iterable of AbortSignals");
      }
      const list = [];
      const iter = signals[P.iteratorSym]();
      while (true) {
        const step = iter.next();
        if (step.done) break;
        const item = step.value;
        if (!hasSignalState(item)) {
          throw new SafeTypeError("AbortSignal.any: every element must be an AbortSignal");
        }
        apply(arrayPush, list, [item]);
      }
      const sig = new AbortSignal(internalToken);
      const outState = getSignalState(sig);
      for (let i = 0; i < list.length; i++) {
        const src = list[i];
        const srcState = getSignalState(src);
        if (srcState.aborted) {
          outState.aborted = true;
          outState.reason = srcState.reason;
          return sig;
        }
      }
      // Keep source signals alive while the composite signal exists, while
      // sources only hold WeakRefs back to the composite signal so a
      // module-scope signal cannot pin per-render signals.
      outState.sources = list;
      const ref = new SafeWeakRef(sig);
      for (let i = 0; i < list.length; i++) {
        const srcState = getSignalState(list[i]);
        if (srcState.dependents === null) srcState.dependents = [];
        apply(arrayPush, srcState.dependents, [ref]);
      }
      return sig;
    }

    get [toStringTag]() {
      return "AbortSignal";
    }
  }

  class AbortController {
    #signal;
    constructor() {
      this.#signal = new AbortSignal(internalToken);
    }
    get signal() {
      return this.#signal;
    }
    abort(reason = undefined) {
      triggerAbort(this.#signal, reason);
    }
    get [toStringTag]() {
      return "AbortController";
    }
  }

  defineWeb("Event", Event);
  defineWeb("CustomEvent", CustomEvent);
  defineWeb("EventTarget", EventTarget);
  defineWeb("AbortSignal", AbortSignal);
  defineWeb("AbortController", AbortController);

  registerClass(Event);
  registerClass(CustomEvent);
  registerClass(EventTarget);
  registerClass(AbortSignal);
  registerClass(AbortController);
})();
