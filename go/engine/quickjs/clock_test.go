//go:build cgo

package quickjs_test

import (
	"encoding/json"
	"maps"
	"math"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
)

var fixedTime = time.Date(2025, 1, 2, 3, 4, 5, 123456789, time.UTC)

func fixedClock(t time.Time) quickjs.Clock {
	return quickjs.ClockFunc(func() time.Time { return t })
}

// stepClock returns base, then base+step, base+2*step, ... one per call.
type stepClock struct {
	base  time.Time
	step  time.Duration
	calls atomic.Int64
}

func (c *stepClock) Now() time.Time {
	n := c.calls.Add(1) - 1
	return c.base.Add(time.Duration(n) * c.step)
}

func TestClockFixed(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Clock: fixedClock(fixedTime),
		Bundle: scriptBundle(`const bootNow = Date.now(); const bootISO = new Date().toISOString();`, `
			return {
				bootNow,
				bootISO,
				now: Date.now(),
				iso: new Date().toISOString(),
				str: Date(),
				strMatch: Date() === new Date(Date.now()).toString(),
				strIgnoresArgs: Date(0) === Date(),
				timeOrigin: performance.timeOrigin,
				perfNow: performance.now(),
				eventTimeStamp: new Event("x").timeStamp,
				perfJSON: JSON.stringify(performance),
			};
		`),
	})
	var res struct {
		BootNow        int64   `json:"bootNow"`
		BootISO        string  `json:"bootISO"`
		Now            int64   `json:"now"`
		ISO            string  `json:"iso"`
		Str            string  `json:"str"`
		StrMatch       bool    `json:"strMatch"`
		StrIgnoresArgs bool    `json:"strIgnoresArgs"`
		TimeOrigin     float64 `json:"timeOrigin"`
		PerfNow        float64 `json:"perfNow"`
		EventTimeStamp float64 `json:"eventTimeStamp"`
		PerfJSON       string  `json:"perfJSON"`
	}
	for range 2 {
		runJSON(t, rt, &res)
		const wantISO = "2025-01-02T03:04:05.123Z"
		wantMs := fixedTime.UnixMilli()
		if res.Now != wantMs || res.BootNow != wantMs {
			t.Errorf("Date.now() = %d (boot %d), want %d", res.Now, res.BootNow, wantMs)
		}
		if res.ISO != wantISO || res.BootISO != wantISO {
			t.Errorf("new Date().toISOString() = %q (boot %q), want %q", res.ISO, res.BootISO, wantISO)
		}
		if !strings.Contains(res.Str, "2025") || !res.StrMatch || !res.StrIgnoresArgs {
			t.Errorf("Date() = %q, matches new Date().toString(): %v, ignores args: %v", res.Str, res.StrMatch, res.StrIgnoresArgs)
		}
		if want := 1735787045123.456789; math.Abs(res.TimeOrigin-want) > 1e-3 {
			t.Errorf("performance.timeOrigin = %f, want %f", res.TimeOrigin, want)
		}
		if res.PerfNow != 0 || res.EventTimeStamp != 0 {
			t.Errorf("performance.now() = %v, Event.timeStamp = %v, want 0 on a fixed clock", res.PerfNow, res.EventTimeStamp)
		}
		var pj struct {
			TimeOrigin float64 `json:"timeOrigin"`
		}
		if err := json.Unmarshal([]byte(res.PerfJSON), &pj); err != nil || pj.TimeOrigin != res.TimeOrigin {
			t.Errorf("performance.toJSON() = %s, want timeOrigin %f", res.PerfJSON, res.TimeOrigin)
		}
	}
}

func TestClockBeforeEpoch(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Clock:  fixedClock(time.Unix(-1, 500_000)),
		Bundle: scriptBundle(``, `return { now: Date.now(), iso: new Date().toISOString() };`),
	})
	var res struct {
		Now int64  `json:"now"`
		ISO string `json:"iso"`
	}
	runJSON(t, rt, &res)
	if res.Now != -1000 || res.ISO != "1969-12-31T23:59:59.000Z" {
		t.Errorf("before 1970: Date.now() = %d, ISO %q; want -1000, 1969-12-31T23:59:59.000Z", res.Now, res.ISO)
	}
}

type steppedReads struct {
	Origin  float64 `json:"origin"`
	Now1    int64   `json:"now1"`
	Now2    int64   `json:"now2"`
	Perf    float64 `json:"perf"`
	DateNew int64   `json:"dateNew"`
}

const steppedBody = `return {
	origin: performance.timeOrigin,
	now1: Date.now(),
	now2: Date.now(),
	perf: performance.now(),
	dateNew: new Date().getTime(),
};`

// TestClockStepping counts every clock read. Booting an engine reads the
// clock once, for performance.timeOrigin; each render then reads it four
// times.
func TestClockStepping(t *testing.T) {
	base := time.UnixMilli(1_700_000_000_000).UTC()
	const step = 1500 * time.Microsecond
	ms := base.UnixMilli()
	origin := float64(ms)

	t.Run("pooled", func(t *testing.T) {
		rt := newRuntime(t, quickjs.Config{
			Clock:    &stepClock{base: base, step: step},
			PoolSize: 1,
			Bundle:   scriptBundle(``, steppedBody),
		})
		// Reads 1-4, then 5-8, on the engine New booted with read 0.
		want := []steppedReads{
			{Origin: origin, Now1: ms + 1, Now2: ms + 3, Perf: 4.5, DateNew: ms + 6},
			{Origin: origin, Now1: ms + 7, Now2: ms + 9, Perf: 10.5, DateNew: ms + 12},
		}
		for i, w := range want {
			var got steppedReads
			runJSON(t, rt, &got)
			if got != w {
				t.Errorf("render %d = %+v, want %+v", i, got, w)
			}
		}
	})

	t.Run("fresh context per request", func(t *testing.T) {
		rt := newRuntime(t, quickjs.Config{
			Clock:                  &stepClock{base: base, step: step},
			PoolSize:               1,
			FreshContextPerRequest: true,
			Bundle:                 scriptBundle(``, steppedBody),
		})
		// New's engine takes read 0 and is discarded. Each render boots a
		// new engine: read 1 then 2-5, read 6 then 7-10.
		want := []steppedReads{
			{Origin: origin + 1.5, Now1: ms + 3, Now2: ms + 4, Perf: 4.5, DateNew: ms + 7},
			{Origin: origin + 9, Now1: ms + 10, Now2: ms + 12, Perf: 4.5, DateNew: ms + 15},
		}
		for i, w := range want {
			var got steppedReads
			runJSON(t, rt, &got)
			if got != w {
				t.Errorf("render %d = %+v, want %+v", i, got, w)
			}
		}
	})

	t.Run("backward", func(t *testing.T) {
		rt := newRuntime(t, quickjs.Config{
			Clock:    &stepClock{base: base, step: -time.Millisecond},
			PoolSize: 1,
			Bundle:   scriptBundle(``, steppedBody),
		})
		var got steppedReads
		runJSON(t, rt, &got)
		want := steppedReads{Origin: origin, Now1: ms - 1, Now2: ms - 2, Perf: 0, DateNew: ms - 4}
		if got != want {
			t.Errorf("backward clock = %+v, want %+v (performance.now clamped at 0)", got, want)
		}
	})
}

// dateFidelityBody exercises Date without reading the clock, so a native
// Date and the Clock wrapper must give identical answers.
const dateFidelityBody = `
	class Stamp extends Date {
		label() { return "stamp:" + this.getTime(); }
	}
	const stamp = new Stamp(42);
	let nowNotCtor = false;
	try { new Date.now(); } catch (e) { nowNotCtor = e instanceof TypeError; }
	const d = new Date(2025, 0, 2, 3, 4, 5, 6);
	const desc = (o, k) => {
		const x = Object.getOwnPropertyDescriptor(o, k);
		return x && { writable: x.writable, enumerable: x.enumerable, configurable: x.configurable, value: typeof x.value };
	};
	return {
		epoch: new Date(0).toISOString(),
		iso: new Date("2025-01-01T00:00:00Z").getTime(),
		parts: [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()],
		copy: new Date(new Date(5)).getTime(),
		invalid: Number.isNaN(new Date(undefined).getTime()),
		parse: Date.parse("2025-01-01T00:00:00.000Z"),
		utc: Date.UTC(2025, 0, 2, 3, 4, 5, 6),
		json: JSON.stringify(new Date(0)),
		clone: structuredClone(new Date(7)).getTime(),
		tag: Object.prototype.toString.call(new Date()),
		isDate: new Date() instanceof Date,
		ctor: new Date().constructor === Date && Date.prototype.constructor === Date,
		protoChain: Object.getPrototypeOf(new Date(1)) === Date.prototype && Object.getPrototypeOf(Date) === Function.prototype,
		length: Date.length,
		name: Date.name,
		nowName: Date.now.name,
		nowLength: Date.now.length,
		nowNotCtor,
		names: Object.getOwnPropertyNames(Date).sort(),
		descs: ["length", "name", "prototype", "now", "parse", "UTC"].map((k) => desc(Date, k)),
		protoCtorDesc: Object.getOwnPropertyDescriptor(Date.prototype, "constructor").enumerable,
		subclass: [stamp instanceof Stamp, stamp instanceof Date, stamp.label(), new Stamp() instanceof Stamp],
		reflect: Reflect.construct(Date, [9]).getTime(),
		frozen: Object.isFrozen(Date) && Object.isFrozen(Date.prototype),
	};
`

func TestClockDateFidelity(t *testing.T) {
	run := func(clock quickjs.Clock) map[string]any {
		rt := newRuntime(t, quickjs.Config{Clock: clock, Bundle: scriptBundle(``, dateFidelityBody)})
		var res map[string]any
		runJSON(t, rt, &res)
		return res
	}
	native := run(nil)
	clocked := run(fixedClock(fixedTime))
	if !reflect.DeepEqual(native, clocked) {
		for _, k := range sortedKeys(native) {
			if !reflect.DeepEqual(native[k], clocked[k]) {
				t.Errorf("%s: native %v, with Clock %v", k, native[k], clocked[k])
			}
		}
	}
	// Spot-check the native baseline, so a broken Date can't pass by
	// being broken the same way twice.
	checks := map[string]any{
		"epoch":   "1970-01-01T00:00:00.000Z",
		"iso":     float64(1735689600000),
		"parse":   float64(1735689600000),
		"utc":     float64(1735787045006),
		"copy":    float64(5),
		"clone":   float64(7),
		"invalid": true,
		"tag":     "[object Date]",
		"isDate":  true,
		"ctor":    true,
		"length":  float64(7),
		"name":    "Date",
		"nowName": "now",
		"frozen":  true,
		"reflect": float64(9),
		"json":    `"1970-01-01T00:00:00.000Z"`,
	}
	for k, want := range checks {
		if got := clocked[k]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s = %v, want %v", k, got, want)
		}
	}
	if got, want := clocked["subclass"], []any{true, true, "stamp:42", true}; !reflect.DeepEqual(got, want) {
		t.Errorf("subclass = %v, want %v", got, want)
	}
}

func sortedKeys(m map[string]any) []string {
	return slices.Sorted(maps.Keys(m))
}

func TestClockSubclassReadsClock(t *testing.T) {
	rt := newRuntime(t, quickjs.Config{
		Clock: fixedClock(fixedTime),
		Bundle: scriptBundle(``, `
			class Stamp extends Date {}
			return { stamp: new Stamp().getTime(), reflect: Reflect.construct(Date, []).getTime() };
		`),
	})
	var res struct {
		Stamp   int64 `json:"stamp"`
		Reflect int64 `json:"reflect"`
	}
	runJSON(t, rt, &res)
	if want := fixedTime.UnixMilli(); res.Stamp != want || res.Reflect != want {
		t.Errorf("new Stamp() = %d, Reflect.construct(Date, []) = %d, want %d", res.Stamp, res.Reflect, want)
	}
}

func TestClockDefault(t *testing.T) {
	before := time.Now()
	rt := newRuntime(t, quickjs.Config{
		Bundle: scriptBundle(``, `
			const a = performance.now();
			const b = performance.now();
			return {
				now: Date.now(),
				newDate: new Date().getTime(),
				origin: performance.timeOrigin,
				monotonic: a >= 0 && b >= a,
				native: Function.prototype.toString.call(Date).includes("[native code]"),
			};
		`),
	})
	var res struct {
		Now       int64   `json:"now"`
		NewDate   int64   `json:"newDate"`
		Origin    float64 `json:"origin"`
		Monotonic bool    `json:"monotonic"`
		Native    bool    `json:"native"`
	}
	runJSON(t, rt, &res)
	after := time.Now()
	lo, hi := before.UnixMilli()-1, after.UnixMilli()+1
	if res.Now < lo || res.Now > hi || res.NewDate < lo || res.NewDate > hi {
		t.Errorf("Date.now() = %d, new Date() = %d, want between %d and %d", res.Now, res.NewDate, lo, hi)
	}
	// The engine started during New.
	if res.Origin < float64(lo) || res.Origin > float64(hi) {
		t.Errorf("performance.timeOrigin = %f, want between %d and %d", res.Origin, lo, hi)
	}
	if !res.Monotonic || !res.Native {
		t.Errorf("without a Clock: performance.now monotonic %v, native Date %v", res.Monotonic, res.Native)
	}
}

func TestClockLockdown(t *testing.T) {
	for name, clock := range map[string]quickjs.Clock{"native": nil, "clock": fixedClock(fixedTime)} {
		t.Run(name, func(t *testing.T) {
			rt := newRuntime(t, quickjs.Config{
				Clock: clock,
				Bundle: scriptBundle(`
					const NativeDate = Date;
					const bootOrigin = performance.timeOrigin;
					try { globalThis.Date = function Date() {}; } catch {}
				`, `
					"use strict";
					const changed = [];
					const attempt = (name, fn) => { try { fn(); changed.push(name); } catch {} };
					const before = Date.now();
					attempt("Date.now", () => { Date.now = () => 1; });
					attempt("defineProperty Date.now", () => Object.defineProperty(Date, "now", { value: () => 1 }));
					attempt("Date.prototype.getTime", () => { Date.prototype.getTime = () => 1; });
					attempt("Date.prototype.constructor", () => { Date.prototype.constructor = Object; });
					attempt("delete Date", () => { if (!delete globalThis.Date) throw new Error(); });
					attempt("defineProperty Date", () => Object.defineProperty(globalThis, "Date", { value: Object }));
					attempt("performance.now", () => { performance.now = () => -1; });
					attempt("performance.timeOrigin", () => { performance.timeOrigin = 1; });
					// Instances may still shadow prototype methods.
					const d = new Date(0);
					d.toJSON = () => "shadowed";
					d.valueOf = () => 3;
					return {
						changed,
						same: Date === NativeDate && Date.prototype.constructor === Date,
						origin: performance.timeOrigin === bootOrigin,
						nowOK: Date.now() >= before && new Date(5).getTime() === 5,
						hostNow: typeof __qjsNow + " " + ("__qjsNow" in globalThis),
						shadow: JSON.stringify(d) + " " + (+d),
					};
				`),
			})
			var res struct {
				Changed []string `json:"changed"`
				Same    bool     `json:"same"`
				Origin  bool     `json:"origin"`
				NowOK   bool     `json:"nowOK"`
				HostNow string   `json:"hostNow"`
				Shadow  string   `json:"shadow"`
			}
			for range 2 {
				runJSON(t, rt, &res)
				if len(res.Changed) != 0 || !res.Same || !res.Origin || !res.NowOK {
					t.Errorf("tampering got through: %+v", res)
				}
				if res.HostNow != "undefined false" {
					t.Errorf("__qjsNow visible to the bundle: %s", res.HostNow)
				}
				if res.Shadow != `"shadowed" 3` {
					t.Errorf("instance shadowing = %s, want \"shadowed\" 3", res.Shadow)
				}
			}
		})
	}
}
