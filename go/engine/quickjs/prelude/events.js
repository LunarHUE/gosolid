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
    mapHas,
    mapDelete,
    mapForEach,
    weakRefDeref,
    onReset,
    raw,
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

  const perfNow = P.perfNow;
  const weakMapGet = WeakMap.prototype.get;
  const weakMapSet = WeakMap.prototype.set;
  const arraySplice = Array.prototype.splice;
  const SafeNumber = P.SafeNumber;

  // An internal state map keeps Event dispatch private without leaking
  // mutable symbols on instances.
  const eventState = new SafeWeakMap();
  const internalToken = {};
  const minSweep = 16;

  const getEventState = (obj) => apply(weakMapGet, eventState, [obj]);
  const setEventState = (obj, val) => apply(weakMapSet, eventState, [obj, val]);
  // Returns an AbortSignal's state, or undefined for anything else. The
  // state is a private field, not a WeakMap value: a composite signal and its
  // sources can point at each other, and QuickJS never collects a WeakMap
  // entry whose value leads back to its key.
  let getSignalState;

  // An AbortSignal.any() signal and its sources share one link. Sources reach
  // the signal only through link.ref, so an unused signal can be collected.
  // While the signal has abort listeners or abort algorithms, link.strong
  // keeps it alive for as long as a source is alive to abort it.
  //
  // A module-scope source outlives the render, so __hostReset drops the
  // strong references that a render added. Otherwise each render would leave
  // its signals and their listeners behind on the source.
  let renderRefs = [];
  onReset(() => {
    const refs = renderRefs;
    renderRefs = [];
    for (let i = 0; i < refs.length; i++) {
      const signal = apply(weakRefDeref, refs[i], []);
      const link = signal ? getSignalState(signal).link : null;
      if (link !== null) {
        link.strong = null;
        link.tracked = false;
      }
    }
  });

  // Call retain for each abort listener or algorithm a signal gains, and
  // release for each one it loses. Both ignore signals that have no link:
  // plain ones, and composites that have aborted.
  const retain = (signal, state) => {
    const link = state.link;
    if (link === null) return;
    link.holds++;
    // A render must not release a hold established at module initialization.
    if (link.strong !== null) return;
    link.strong = signal;
    if (!link.tracked && raw.InRender("") === "1") {
      link.tracked = true;
      apply(arrayPush, renderRefs, [link.ref]);
    }
  };
  const release = (state) => {
    const link = state.link;
    if (link !== null && --link.holds === 0) link.strong = null;
  };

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
        timeStamp: perfNow(),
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
      let signalState = null;
      if (signal !== null) {
        signalState = getSignalState(signal);
        if (!signalState) {
          throw new SafeTypeError("EventTarget.addEventListener: signal must be an AbortSignal");
        }
        if (signalState.aborted) return;
      }

      let list = apply(mapGet, this.#listeners, [key]);
      if (!list) {
        list = [];
        apply(mapSet, this.#listeners, [key, list]);
      }
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.listener === listener && entry.capture === capture) {
          return;
        }
      }
      const entry = { listener, capture, once, removed: false, signalState };
      apply(arrayPush, list, [entry]);
      if (key === "abort") {
        const own = getSignalState(this);
        if (own) retain(this, own);
      }
      // An abort algorithm, not an abort listener: every algorithm runs
      // before the signal's first abort listener.
      if (signalState !== null) {
        if (signalState.algorithms === null) signalState.algorithms = new SafeMap();
        apply(mapSet, signalState.algorithms, [entry, () => this.#remove(key, entry)]);
        retain(signal, signalState);
      }
    }

    removeEventListener(type, listener, options = undefined) {
      if (listener === null || listener === undefined) return;
      const key = SafeString(type);
      const capture = parseCapture(options);
      const list = apply(mapGet, this.#listeners, [key]);
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (entry.listener === listener && entry.capture === capture) {
          this.#remove(key, entry);
          return;
        }
      }
    }

    #remove(key, entry) {
      if (entry.removed) return;
      entry.removed = true;
      const list = apply(mapGet, this.#listeners, [key]);
      for (let i = 0; i < list.length; i++) {
        if (list[i] === entry) {
          apply(arraySplice, list, [i, 1]);
          break;
        }
      }
      if (list.length === 0) apply(mapDelete, this.#listeners, [key]);
      if (key === "abort") {
        const own = getSignalState(this);
        if (own) release(own);
      }
      const { signalState } = entry;
      if (signalState !== null) {
        if (signalState.algorithms !== null) apply(mapDelete, signalState.algorithms, [entry]);
        release(signalState);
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
            this.#remove(s.type, entry);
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

  const { dispatchEvent } = EventTarget.prototype;

  const markAborted = (state, reason) => {
    state.aborted = true;
    state.reason = reason;
    state.sources = null;
    state.dependents = null;
    if (state.link !== null) {
      state.link.strong = null;
      state.link = null;
    }
  };

  const runAbortSteps = (signal) => {
    const state = getSignalState(signal);
    const algorithms = state.algorithms;
    state.algorithms = null;
    if (algorithms !== null) apply(mapForEach, algorithms, [(algorithm) => algorithm()]);
    apply(dispatchEvent, signal, [new Event("abort")]);
  };

  // The DOM standard's "signal abort". Every dependent signal reads as
  // aborted before the first listener runs, then each signal runs its
  // algorithms and listeners, the source first.
  const triggerAbort = (signal, reason) => {
    const state = getSignalState(signal);
    if (state.aborted) return;
    const links = state.dependents;
    markAborted(state, reason === undefined ? defaultAbortReason() : reason);
    const toAbort = [signal];
    if (links !== null) {
      for (let i = 0; i < links.length; i++) {
        const dep = apply(weakRefDeref, links[i].ref, []);
        const depState = dep ? getSignalState(dep) : null;
        if (depState === null || depState.aborted) continue;
        markAborted(depState, state.reason);
        apply(arrayPush, toAbort, [dep]);
      }
    }
    for (let i = 0; i < toAbort.length; i++) runAbortSteps(toAbort[i]);
  };

  // Adds link to a source. Links of collected and aborted signals are swept
  // whenever the list doubles, so a module-scope source doesn't grow by one
  // dead link per render.
  const addDependent = (state, link) => {
    if (state.dependents === null) state.dependents = [];
    if (state.dependents.length >= state.sweepAt) {
      const live = [];
      for (let i = 0; i < state.dependents.length; i++) {
        const dep = apply(weakRefDeref, state.dependents[i].ref, []);
        if (dep && !getSignalState(dep).aborted) apply(arrayPush, live, [state.dependents[i]]);
      }
      state.dependents = live;
      state.sweepAt = P.max(minSweep, live.length * 2);
    }
    apply(arrayPush, state.dependents, [link]);
  };

  class AbortSignal extends EventTarget {
    #state = {
      aborted: false,
      reason: undefined,
      algorithms: null, // listener entry -> function that removes it
      dependents: null, // links of the AbortSignal.any() signals made from this one
      sweepAt: minSweep,
      sources: null, // of an AbortSignal.any() signal: the plain signals it follows
      link: null,
    };
    #onabort = null;
    #onabortWrapper = null;

    constructor(token) {
      if (token !== internalToken) {
        throw new SafeTypeError("Illegal constructor");
      }
      super();
    }

    static {
      getSignalState = (obj) =>
        obj !== null && typeof obj === "object" && #state in obj ? obj.#state : undefined;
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
        if (!getSignalState(item)) {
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
      // Follow the plain signals behind a composite source, not the composite.
      // It may be collected before they abort, and one pass over a source's
      // dependents then reaches every nested signal.
      const seen = new SafeMap();
      const sources = [];
      for (let i = 0; i < list.length; i++) {
        const nested = getSignalState(list[i]).sources;
        const from = nested === null ? [list[i]] : nested;
        for (let j = 0; j < from.length; j++) {
          if (apply(mapHas, seen, [from[j]])) continue;
          apply(mapSet, seen, [from[j], true]);
          apply(arrayPush, sources, [from[j]]);
        }
      }
      outState.sources = sources;
      const link = { ref: new SafeWeakRef(sig), strong: null, holds: 0, tracked: false };
      outState.link = link;
      for (let i = 0; i < sources.length; i++) addDependent(getSignalState(sources[i]), link);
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
