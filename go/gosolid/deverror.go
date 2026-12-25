//go:build gosolid_dev

package gosolid

import (
	"errors"
	"html/template"
	"net/http"
	"strings"
)

// devRenderError is what the dev error page shows, in the shape Vite's
// ErrorOverlay takes.
type devRenderError struct {
	Message string `json:"message"`
	Stack   string `json:"stack"`
	ID      string `json:"id,omitempty"`
	Plugin  string `json:"plugin"`
}

// The page works without JS. With it, Vite's client draws its error overlay
// over the page, with links that open stack frames in the editor, and
// reloads the page when a source file changes. html/template escapes every
// value for its context, including the JSON in the module script.
var devErrorPage = template.Must(template.New("dev-error").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>500 Server render failed</title>
<style>
body { margin: 0; padding: 32px 16px; font: 14px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #181818; color: #e8e8e8; }
main { max-width: 960px; margin: 0 auto; }
h1 { margin: 0 0 8px; font-size: 18px; color: #ff5555; }
p { margin: 0 0 16px; color: #aaa; }
pre { margin: 0; padding: 16px; overflow-x: auto; white-space: pre-wrap; word-break: break-word; background: #222; border-left: 4px solid #ff5555; }
.stack { margin-top: 12px; color: #aaa; border-left-color: #555; }
</style>
</head>
<body>
<main>
<h1>Server render failed</h1>
<p>{{with .Err.ID}}Route <code>{{.}}</code>, {{end}}URL <code>{{.URL}}</code>. This page only shows in dev mode.</p>
<pre>{{.Err.Message}}</pre>
{{with .Err.Stack}}<pre class="stack">{{.}}</pre>{{end}}
</main>
<script type="module">
import { ErrorOverlay, createHotContext } from "/@vite/client";
const err = {{.Overlay}};
document.body.appendChild(new ErrorOverlay(err));
createHotContext("/__gosolid/ssr-error").on({{.Event}}, () => location.reload());
</script>
</body>
</html>
`))

// splitJSError splits a runtime error into its first line, the message, and
// the rest, the JS stack, when the engine appended one.
func splitJSError(text string) (message, stack string) {
	message, stack, _ = strings.Cut(text, "\n")
	return message, strings.TrimRight(stack, "\n")
}

// overlayStack is the stack Vite's overlay gets. The overlay links only
// absolute paths, while the page and the log show paths from the app root.
func overlayStack(err error) string {
	text := err.Error()
	if e, ok := errors.AsType[*symbolicatedError](err); ok && e.overlay != "" {
		// err may wrap e in more text.
		text = strings.Replace(text, e.msg, e.overlay, 1)
	}
	_, stack := splitJSError(text)
	return stack
}

// writeDevRenderError answers a failed render in dev mode with a page that
// shows the error, and Vite's overlay on top of it.
func (a *App) writeDevRenderError(w http.ResponseWriter, r *http.Request, route string, err error) {
	message, stack := splitJSError(err.Error())
	if d, ok := DiagnoseRenderError(err); ok && !strings.Contains(message, "gosolid["+d.Code+"]:") {
		message = message + "\n\ngosolid[" + d.Code + "]: " + d.Hint
	}
	data := struct {
		Err     devRenderError
		Overlay devRenderError
		URL     string
		Event   string
	}{
		Err:   devRenderError{Message: message, Stack: stack, ID: route, Plugin: "gosolid:ssr"},
		URL:   r.URL.RequestURI(),
		Event: DevSourceChangedEvent,
	}
	data.Overlay = data.Err
	data.Overlay.Stack = overlayStack(err)
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusInternalServerError)
	if err := devErrorPage.Execute(w, data); err != nil {
		a.logger.WarnContext(r.Context(), "gosolid: writing the dev error page", "err", err)
	}
}
