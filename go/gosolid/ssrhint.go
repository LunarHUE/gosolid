package gosolid

import (
	"fmt"
	"regexp"
	"strings"
)

// RenderDiagnosis describes a recognized QuickJS SSR ReferenceError and an
// actionable one-line hint for fixing it.
type RenderDiagnosis struct {
	Code   string // "GS820", "GS821", "GS822"
	Global string // missing global name, e.g. "window"
	Kind   string // "browser", "node", "web"
	Hint   string // single-line remediation advice
}

var (
	refErrPattern = regexp.MustCompile(`ReferenceError: '?([A-Za-z_$][A-Za-z0-9_$]*)'? is not defined`)
	framePattern  = regexp.MustCompile(`^\s*at\s+(?:([^\s(]+)\s+\(([^)]+)\)|(\S+))`)
	pkgPattern    = regexp.MustCompile(`node_modules/((?:@[^/]+/)?[^/]+)`)
)

// browserGlobals are DOM and browser-only globals that QuickJS intentionally
// leaves undefined during SSR.
var browserGlobals = map[string]struct{}{
	"window": {}, "document": {}, "navigator": {}, "self": {}, "top": {},
	"parent": {}, "frames": {}, "location": {}, "history": {}, "screen": {},
	"visualViewport": {}, "localStorage": {}, "sessionStorage": {}, "indexedDB": {},
	"caches": {}, "cookieStore": {}, "matchMedia": {}, "getComputedStyle": {},
	"getSelection": {}, "requestAnimationFrame": {}, "cancelAnimationFrame": {},
	"requestIdleCallback": {}, "cancelIdleCallback": {}, "alert": {}, "confirm": {},
	"prompt": {}, "scrollTo": {}, "innerWidth": {}, "innerHeight": {},
	"devicePixelRatio": {}, "addEventListener": {}, "removeEventListener": {},
	"dispatchEvent": {}, "customElements": {}, "HTMLElement": {}, "Element": {},
	"Node": {}, "Document": {}, "DocumentFragment": {}, "ShadowRoot": {},
	"Image": {}, "Audio": {}, "MutationObserver": {}, "ResizeObserver": {},
	"IntersectionObserver": {}, "PerformanceObserver": {}, "BroadcastChannel": {},
	"MessageChannel": {}, "Worker": {}, "SharedWorker": {}, "WebSocket": {},
	"EventSource": {}, "XMLHttpRequest": {}, "FileReader": {}, "Notification": {},
	"DOMParser": {}, "XMLSerializer": {}, "CSS": {}, "CSSStyleSheet": {},
	"FontFace": {}, "OffscreenCanvas": {}, "AudioContext": {}, "RTCPeerConnection": {},
	"MouseEvent": {}, "KeyboardEvent": {}, "PointerEvent": {}, "TouchEvent": {},
	"FocusEvent": {}, "InputEvent": {}, "WheelEvent": {}, "DragEvent": {},
	"ClipboardEvent": {}, "SubmitEvent": {}, "UIEvent": {},
}

// nodeGlobals are Node.js globals that do not exist in QuickJS.
var nodeGlobals = map[string]struct{}{
	"process": {}, "Buffer": {}, "require": {}, "module": {},
	"global": {}, "__dirname": {}, "__filename": {},
}

// webGlobals are Web Platform APIs that QuickJS SSR deliberately omits by default.
var webGlobals = map[string]struct{}{
	"fetch": {}, "Request": {}, "Response": {}, "Intl": {},
	"ReadableStream": {}, "WritableStream": {}, "TransformStream": {},
	"Blob": {}, "File": {}, "FormData": {}, "CompressionStream": {},
	"DecompressionStream": {}, "WebAssembly": {}, "URLPattern": {},
}

// DiagnoseRenderError inspects err for a QuickJS ReferenceError on a known
// browser-only, Node-only, or omitted Web Platform global and returns a
// structured diagnosis with a one-line fix. The hint text contains no request
// data and is safe to log in production.
func DiagnoseRenderError(err error) (RenderDiagnosis, bool) {
	if err == nil {
		return RenderDiagnosis{}, false
	}
	msg := err.Error()
	m := refErrPattern.FindStringSubmatch(msg)
	if m == nil {
		return RenderDiagnosis{}, false
	}
	name := m[1]

	code, kind := classifyMissingGlobal(name)
	if code == "" {
		return RenderDiagnosis{}, false
	}

	frames := parseJSFrames(msg)
	where := formatWhere(frames)
	hint := buildRenderHint(name, kind, msg, frames, where)

	return RenderDiagnosis{
		Code:   code,
		Global: name,
		Kind:   kind,
		Hint:   hint,
	}, true
}

func classifyMissingGlobal(name string) (code, kind string) {
	if _, ok := browserGlobals[name]; ok {
		return "GS820", "browser"
	}
	if _, ok := nodeGlobals[name]; ok {
		return "GS821", "node"
	}
	if _, ok := webGlobals[name]; ok {
		return "GS822", "web"
	}
	return "", ""
}

type jsFrame struct {
	fn  string
	loc string
}

func parseJSFrames(msg string) []jsFrame {
	var out []jsFrame
	for line := range strings.SplitSeq(msg, "\n") {
		m := framePattern.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		if m[3] != "" {
			out = append(out, jsFrame{loc: m[3]})
		} else {
			out = append(out, jsFrame{fn: m[1], loc: m[2]})
		}
	}
	return out
}

func formatWhere(frames []jsFrame) string {
	if len(frames) == 0 {
		return ""
	}
	top := frames[0]
	var parts []string
	if isComponentName(top.fn) {
		parts = append(parts, "in "+top.fn)
	}
	if m := pkgPattern.FindStringSubmatch(top.loc); m != nil {
		parts = append(parts, "package "+m[1])
	}
	if len(parts) == 0 {
		return ""
	}
	return " (" + strings.Join(parts, ", ") + ")"
}

func isComponentName(fn string) bool {
	if fn == "" || fn[0] < 'A' || fn[0] > 'Z' {
		return false
	}
	for i := 1; i < len(fn); i++ {
		c := fn[i]
		isAlpha := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
		isDigit := c >= '0' && c <= '9'
		if !isAlpha && !isDigit && c != '_' && c != '$' {
			return false
		}
	}
	return true
}

func hasServerEffectFrame(frames []jsFrame) bool {
	limit := min(len(frames), 6)
	for _, f := range frames[:limit] {
		if f.fn == "serverEffect" || strings.HasSuffix(f.fn, ".serverEffect") {
			return true
		}
	}
	return false
}

func buildRenderHint(name, kind, msg string, frames []jsFrame, where string) string {
	switch kind {
	case "browser":
		if hasServerEffectFrame(frames) {
			return fmt.Sprintf(
				"%s exists only in the browser%s: Solid 2 runs the first function of createEffect() during SSR; read %s in its second function or in onSettled()",
				name, where, name,
			)
		}
		if strings.Contains(msg, "load bundle:") {
			return fmt.Sprintf(
				"%s exists only in the browser%s: a module reads it at import time; load it with clientOnly(() => import(...)) or name it *.client.tsx",
				name, where,
			)
		}
		return fmt.Sprintf(
			"%s exists only in the browser%s: render it inside <ClientOnly>, load the component with clientOnly(), move it to a *.client.tsx module, or guard it with isServer",
			name, where,
		)
	case "node":
		switch name {
		case "process":
			return fmt.Sprintf("process is a Node global not present in QuickJS%s: use import.meta.env for build-time config or pass values from Go", where)
		case "Buffer":
			return fmt.Sprintf("Buffer is a Node global not present in QuickJS%s: use Uint8Array, TextEncoder/TextDecoder, or atob/btoa", where)
		default:
			return fmt.Sprintf("%s is a Node global not present in QuickJS%s: move server work into a Go server function or use ES modules", name, where)
		}
	case "web":
		switch name {
		case "fetch", "Request", "Response":
			return fmt.Sprintf("%s is not provided in QuickJS SSR%s: declare data in route.data and load it with a Go server function", name, where)
		case "Intl":
			return fmt.Sprintf("Intl is not included in QuickJS by default%s: format values in Go or enable gosolid({ intl: { locales: [...] } }) with @lunarhue/gosolid-intl", where)
		default:
			return fmt.Sprintf("%s is not provided in QuickJS SSR%s: handle binary or stream work in Go or in the browser", name, where)
		}
	default:
		return ""
	}
}
