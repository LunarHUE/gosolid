//go:build cgo

package quickjs

import (
	"strconv"
	"time"
)

// Clock supplies the wall-clock time JS sees through Date and performance
// when set as [Config.Clock]. Now runs on the render goroutine, inside the
// call from JS, and engines call it concurrently, so it must be safe for
// concurrent use and must not block for long.
//
// A fixed or stepping Clock makes SSR snapshot tests stable. With a Clock
// set:
//
//   - Date.now(), new Date() and Date() read Clock.Now. Every other Date
//     call works as usual.
//   - performance.timeOrigin is Clock.Now when the engine booted, and
//     performance.now() is the time since then, never less than 0. With
//     FreshContextPerRequest, each render boots its own engine.
//   - Event.timeStamp follows performance.now().
//
// Timers still run on real time: setTimeout(fn, 100) fires 100ms later
// whatever the Clock says.
type Clock interface {
	Now() time.Time
}

// ClockFunc adapts a function to [Clock]:
//
//	fixed := time.Date(2025, 1, 2, 3, 4, 5, 0, time.UTC)
//	quickjs.Config{Clock: quickjs.ClockFunc(func() time.Time { return fixed })}
type ClockFunc func() time.Time

// Now returns f().
func (f ClockFunc) Now() time.Time { return f() }

// hostNow serves prelude/clock.js. It replies "<ms> <ns>": whole Unix
// milliseconds, rounded down, then the nanoseconds past that millisecond.
// Two integers keep Date.now() exact, where one float64 of milliseconds
// could round up to the next millisecond.
func (r *Runtime) hostNow(string) (string, error) {
	t := r.clock.Now()
	b := make([]byte, 0, 24)
	b = strconv.AppendInt(b, t.UnixMilli(), 10)
	b = append(b, ' ')
	b = strconv.AppendInt(b, int64(t.Nanosecond()%int(time.Millisecond)), 10)
	return string(b), nil
}
