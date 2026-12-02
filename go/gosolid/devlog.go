package gosolid

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// How much timing detail a request line in the dev log shows. See
// [DevLogOptions].
const (
	// TimingsRender shows only the render time, or the data time on /_data.
	TimingsRender = "render"
	// TimingsSummary adds compile, shell and middleware. It is the default.
	TimingsSummary = "summary"
	// TimingsDetailed shows every middleware and every loader.
	TimingsDetailed = "detailed"
	// TimingsOff shows the status and total time only.
	TimingsOff = "off"
)

// ColorMode says when [NewDevHandler] writes ANSI colors.
type ColorMode int

const (
	// ColorAuto colors output when the writer is a terminal.
	ColorAuto ColorMode = iota
	// ColorAlways always colors output.
	ColorAlways
	// ColorNever never colors output.
	ColorNever
)

// DevLogOptions configures [NewDevHandler].
type DevLogOptions struct {
	// Timings is [TimingsRender], [TimingsSummary], [TimingsDetailed] or
	// [TimingsOff]. "" means summary. The GOSOLID_LOG_TIMINGS environment
	// variable wins over it.
	Timings string
	// Assets shows static asset requests, which are hidden by default.
	Assets bool
	// Color says when to color output. A non-empty NO_COLOR environment
	// variable turns color off whatever this says.
	Color ColorMode
	// JSON writes single-line JSON records instead, the way
	// [slog.NewJSONHandler] does. GOSOLID_LOG_FORMAT=json turns it on.
	JSON bool
	// Level is the minimum level written. nil means Info.
	Level slog.Leveler
}

// NewDevHandler returns a [slog.Handler] for development. Every line starts
// with a source badge padded to four characters, the same format the Vite
// plugin prints:
//
//	http  GET   /machines/m1   200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)
//	http  DATA  /admin         403 in 1ms   (auth: 403)
//	ssr   ✓ ready 6 routes in 38ms
//	ssr   LOG   hello world
//	go    INFO  listening  addr=http://127.0.0.1:8080
//
// Request records (see [WithRequestLog]) get the http badge, JS console
// output (records with source=ssr) the ssr badge, and every other record
// the go badge with its level, message and key=value pairs. With
// JSON set, or GOSOLID_LOG_FORMAT=json in the environment, it writes JSON
// records instead, which is what the Vite plugin expects from a Go server
// it runs.
//
// In dev mode, an App with [WithLogger] logs through NewDevHandler on
// os.Stderr, and one without does too when stderr is a terminal or
// GOSOLID_LOG_FORMAT is json. To send the app's own slog calls the same
// way, set [LoggerConfig.SetDefault].
func NewDevHandler(w io.Writer, opts DevLogOptions) slog.Handler {
	if os.Getenv("GOSOLID_LOG_FORMAT") == "json" {
		opts.JSON = true
	}
	if opts.Level == nil {
		opts.Level = slog.LevelInfo
	}
	if opts.JSON {
		return slog.NewJSONHandler(w, &slog.HandlerOptions{Level: opts.Level})
	}
	if t := os.Getenv("GOSOLID_LOG_TIMINGS"); validTimings(t) {
		opts.Timings = t
	}
	if !validTimings(opts.Timings) {
		opts.Timings = TimingsSummary
	}
	color := opts.Color == ColorAlways || (opts.Color == ColorAuto && isTerminal(w))
	if os.Getenv("NO_COLOR") != "" {
		color = false
	}
	return &devHandler{w: w, mu: &sync.Mutex{}, opts: opts, color: color}
}

func validTimings(t string) bool {
	switch t {
	case TimingsRender, TimingsSummary, TimingsDetailed, TimingsOff:
		return true
	}
	return false
}

// isTerminal reports whether w is a character device, such as a terminal.
func isTerminal(w io.Writer) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	fi, err := f.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}

// defaultDevLogger returns the logger dev mode uses when the app sets none,
// or nil to keep [slog.Default].
func defaultDevLogger() *slog.Logger {
	if os.Getenv("GOSOLID_LOG_FORMAT") != "json" && !isTerminal(os.Stderr) {
		return nil
	}
	return slog.New(NewDevHandler(os.Stderr, DevLogOptions{}))
}

type devHandler struct {
	w     io.Writer
	mu    *sync.Mutex
	opts  DevLogOptions
	color bool
	// pre holds the attributes from WithAttrs, already formatted, and group
	// the WithGroup prefix for later keys.
	pre   []string
	group string
	// ssr is set once WithAttrs adds source=ssr.
	ssr bool
}

func (h *devHandler) Enabled(_ context.Context, l slog.Level) bool {
	return l >= h.opts.Level.Level()
}

func (h *devHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	h2 := *h
	h2.pre = append([]string(nil), h.pre...)
	for _, a := range attrs {
		if h.group == "" && isSSRSource(a) {
			h2.ssr = true
			continue
		}
		h2.pre = appendAttr(h2.pre, h.group, a)
	}
	return &h2
}

func (h *devHandler) WithGroup(name string) slog.Handler {
	if name == "" {
		return h
	}
	h2 := *h
	h2.group = h.group + name + "."
	return &h2
}

// ANSI codes the handler uses.
const (
	ansiReset   = "\x1b[0m"
	ansiBold    = "\x1b[1m"
	ansiDim     = "\x1b[2m"
	ansiRed     = "\x1b[31m"
	ansiGreen   = "\x1b[32m"
	ansiYellow  = "\x1b[33m"
	ansiBlue    = "\x1b[34m"
	ansiMagenta = "\x1b[35m"
)

// jsConsoleMessage is the message the QuickJS engine logs JS console output
// under, with the text in a "message" attribute and source=ssr.
const jsConsoleMessage = "js console"

func isSSRSource(a slog.Attr) bool {
	return a.Key == "source" && a.Value.Kind() == slog.KindString && a.Value.String() == "ssr"
}

// badge starts a line: two spaces, the source padded to four characters in
// its color, two spaces.
func (h *devHandler) badge(source, code string) string {
	return "  " + h.paint(code, source) + strings.Repeat(" ", 4-len(source)) + "  "
}

func (h *devHandler) paint(code, s string) string {
	if !h.color || s == "" {
		return s
	}
	return code + s + ansiReset
}

func (h *devHandler) Handle(_ context.Context, r slog.Record) error {
	var line string
	switch {
	case r.Message == RequestLogMessage && h.group == "":
		req, ok := requestFromRecord(r)
		if !ok {
			line = h.plain(r)
			break
		}
		if req.kind == KindAsset && !h.opts.Assets {
			return nil
		}
		line = h.request(req)
	case r.Message == SSRReadyMessage && h.group == "":
		var routes int64
		var route string
		var took float64
		r.Attrs(func(a slog.Attr) bool {
			switch a.Key {
			case "routes":
				routes = a.Value.Int64()
			case "route":
				route = a.Value.String()
			case "ms":
				took = a.Value.Float64()
			}
			return true
		})
		what := fmt.Sprintf("%d routes", routes)
		if route != "" {
			what = route
		}
		line = fmt.Sprintf("%s%s ready %s in %s", h.badge("ssr", ansiMagenta), h.paint(ansiGreen, "✓"), what, formatMs(took))
	default:
		line = h.plain(r)
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	_, err := io.WriteString(h.w, line+"\n")
	return err
}

// plain formats a record as a badge, its level, its message and dimmed
// key=value pairs. JS console output gets the ssr badge and LOG for INFO.
func (h *devHandler) plain(r slog.Record) string {
	ssr := h.ssr
	if h.group == "" {
		r.Attrs(func(a slog.Attr) bool {
			if isSSRSource(a) {
				ssr = true
				return false
			}
			return true
		})
	}
	console := ssr && r.Message == jsConsoleMessage
	msg := r.Message
	kv := append([]string(nil), h.pre...)
	r.Attrs(func(a slog.Attr) bool {
		switch {
		case h.group == "" && isSSRSource(a):
		case console && h.group == "" && a.Key == "message":
			msg = a.Value.String()
		default:
			kv = appendAttr(kv, h.group, a)
		}
		return true
	})

	var b strings.Builder
	if ssr {
		b.WriteString(h.badge("ssr", ansiMagenta))
	} else {
		b.WriteString(h.badge("go", ansiBlue))
	}
	label, code := r.Level.String(), ansiDim
	switch {
	case r.Level >= slog.LevelError:
		label, code = "ERROR", ansiRed
	case r.Level >= slog.LevelWarn:
		label, code = "WARN", ansiYellow
	case r.Level >= slog.LevelInfo:
		label = "INFO"
		if ssr {
			label = "LOG"
		}
	case r.Level >= slog.LevelDebug:
		label = "DEBUG"
	}
	b.WriteString(h.paint(code, label) + strings.Repeat(" ", max(1, 6-len(label))))
	b.WriteString(msg)
	if len(kv) > 0 {
		b.WriteString("  " + h.paint(ansiDim, strings.Join(kv, " ")))
	}
	return strings.TrimRight(b.String(), " ")
}

// appendAttr formats a as key=value, group members as group.key=value.
func appendAttr(out []string, prefix string, a slog.Attr) []string {
	a.Value = a.Value.Resolve()
	if a.Equal(slog.Attr{}) {
		return out
	}
	if a.Value.Kind() == slog.KindGroup {
		p := prefix
		if a.Key != "" {
			p += a.Key + "."
		}
		for _, g := range a.Value.Group() {
			out = appendAttr(out, p, g)
		}
		return out
	}
	return append(out, prefix+a.Key+"="+attrString(a.Value))
}

func attrString(v slog.Value) string {
	var s string
	switch v.Kind() {
	case slog.KindString:
		s = v.String()
	case slog.KindTime:
		s = v.Time().Format(time.RFC3339Nano)
	case slog.KindAny:
		if err, ok := v.Any().(error); ok {
			s = err.Error()
		} else {
			s = fmt.Sprintf("%+v", v.Any())
		}
	default:
		s = v.String()
	}
	if s == "" || strings.ContainsAny(s, " =\"\t\r\n") {
		return strconv.Quote(s)
	}
	return s
}

// devRequest is a request record read back from its attributes.
type devRequest struct {
	kind, method, path string
	status             int64
	total, compile     float64
	middleware, shell  float64
	data, render       float64
	steps              []map[string]any
	loaders            []map[string]any
	aborted            bool
}

func requestFromRecord(r slog.Record) (devRequest, bool) {
	var q devRequest
	r.Attrs(func(a slog.Attr) bool {
		v := a.Value
		switch a.Key {
		case "kind":
			q.kind = v.String()
		case "method":
			q.method = v.String()
		case "path":
			q.path = v.String()
		case "status":
			q.status = v.Int64()
		case "total_ms":
			q.total = v.Float64()
		case "compile_ms":
			q.compile = v.Float64()
		case "middleware_ms":
			q.middleware = v.Float64()
		case "shell_ms":
			q.shell = v.Float64()
		case "data_ms":
			q.data = v.Float64()
		case "render_ms":
			q.render = v.Float64()
		case "middleware":
			q.steps, _ = v.Any().([]map[string]any)
		case "loaders":
			q.loaders, _ = v.Any().([]map[string]any)
		case "aborted":
			q.aborted = v.Bool()
		}
		return true
	})
	return q, q.kind != ""
}

// request formats a request line. The badge and status are green for 2xx,
// yellow for 3xx and 4xx, red for 5xx.
func (h *devHandler) request(q devRequest) string {
	label := q.method
	if q.kind == KindData {
		label = "DATA"
	}
	code := ansiGreen
	switch {
	case q.status >= 500:
		code = ansiRed
	case q.status >= 300:
		code = ansiYellow
	}
	line := fmt.Sprintf("%s%s%s%-14s %s in %-5s", h.badge("http", code), h.paint(ansiBold, label), strings.Repeat(" ", max(1, 6-len(label))), q.path, h.paint(code, strconv.FormatInt(q.status, 10)), formatMs(q.total))
	parts := timingParts(h.opts.Timings, q)
	if q.aborted {
		parts = append(parts, "aborted")
	}
	if len(parts) == 0 {
		return strings.TrimRight(line, " ")
	}
	return line + " " + h.paint(ansiDim, "("+strings.Join(parts, ", ")+")")
}

// timingParts lists the phases a request line shows in parentheses. The
// Vite plugin's logger.ts formats the same way; keep the two in step.
func timingParts(mode string, q devRequest) []string {
	if mode == TimingsOff {
		return nil
	}
	var stop string
	if n := len(q.steps); n > 0 {
		stop = stopPart(q.steps[n-1])
	}
	main := func() []string {
		switch {
		case q.kind == KindData && q.data > 0:
			return []string{"data: " + formatMs(q.data)}
		case q.kind != KindData && q.render > 0:
			return []string{"render: " + formatMs(q.render)}
		}
		return nil
	}
	if mode == TimingsRender {
		if stop != "" {
			return []string{stop}
		}
		return main()
	}
	var parts []string
	if q.compile > 0 {
		parts = append(parts, "compile: "+formatMs(q.compile))
	}
	switch {
	case mode == TimingsDetailed:
		for _, s := range q.steps {
			if p := stopPart(s); p != "" {
				parts = append(parts, p)
			} else {
				parts = append(parts, fmt.Sprint(s["name"])+": "+formatMs(num(s["ms"])))
			}
		}
	case stop != "":
		parts = append(parts, stop)
	case len(q.steps) == 1:
		parts = append(parts, fmt.Sprint(q.steps[0]["name"])+": "+formatMs(q.middleware))
	case len(q.steps) > 1:
		parts = append(parts, "middleware: "+formatMs(q.middleware))
	}
	if q.shell > 0 {
		parts = append(parts, "shell: "+formatMs(q.shell))
	}
	if mode == TimingsDetailed {
		for _, l := range q.loaders {
			name := fmt.Sprint(l["key"])
			if l["key"] == nil {
				name = fmt.Sprint(l["capability"])
			}
			if code, ok := l["code"]; ok {
				parts = append(parts, name+": "+fmt.Sprint(code))
			} else {
				parts = append(parts, name+": "+formatMs(num(l["ms"])))
			}
		}
	}
	return append(parts, main()...)
}

// stopPart describes a middleware step that stopped the request, or
// returns "" for one that let it through.
func stopPart(s map[string]any) string {
	name := fmt.Sprint(s["name"])
	switch s["outcome"] {
	case StepRedirect:
		return name + ": -> " + fmt.Sprint(s["location"])
	case StepStatus:
		return name + ": " + fmt.Sprint(s["status"])
	case StepError:
		return name + ": error"
	}
	return ""
}

func num(v any) float64 {
	f, _ := v.(float64)
	return f
}

// formatMs formats a duration in milliseconds: whole milliseconds below a
// second, tenths of a second above.
func formatMs(v float64) string {
	if v >= 1000 {
		return strconv.FormatFloat(v/1000, 'f', 1, 64) + "s"
	}
	return strconv.Itoa(int(math.Round(v))) + "ms"
}
