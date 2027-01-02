package ipc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/lunarhue/gosolid/go/gosolid"
)

// renderMsg is a render frame's payload: the fields of a
// [gosolid.RenderRequest].
type renderMsg struct {
	URL           string                `json:"url"`
	BuildID       string                `json:"buildId"`
	Nonce         string                `json:"nonce,omitempty"`
	Views         []gosolid.ViewRequest `json:"views"`
	Contexts      []map[string]any      `json:"contexts,omitempty"`
	Routes        []gosolid.RenderRoute `json:"routes,omitempty"`
	TrailingSlash gosolid.TrailingSlash `json:"trailingSlash,omitempty"`
}

func (m *renderMsg) request() gosolid.RenderRequest {
	return gosolid.RenderRequest{URL: m.URL, BuildID: m.BuildID, Nonce: m.Nonce, Views: m.Views, Contexts: m.Contexts, Routes: m.Routes, TrailingSlash: m.TrailingSlash}
}

// decodeRender parses a render frame. Numbers in the contexts stay
// json.Number, so they reach the runtime digit for digit.
func decodeRender(payload []byte) (renderMsg, error) {
	var m renderMsg
	dec := json.NewDecoder(bytes.NewReader(payload))
	dec.UseNumber()
	err := dec.Decode(&m)
	return m, err
}

// fetchMsg asks the client to run its DataFunc.
type fetchMsg struct {
	ID   uint64 `json:"id"`
	View int    `json:"view"`
	Key  string `json:"key"`
}

// dataMsg answers a fetchMsg with the JSON value or an error.
type dataMsg struct {
	ID    uint64          `json:"id"`
	Value json.RawMessage `json:"value,omitempty"`
	Error *wireError      `json:"error,omitempty"`
}

// wireError is an error on the wire. Kind names the sentinel the error
// matched where it happened, so errors.Is still works on the other side.
type wireError struct {
	Message string `json:"message"`
	Kind    string `json:"kind,omitempty"`
	Busy    bool   `json:"busy,omitempty"`
}

// Error kinds. Each one maps to the sentinel a [RemoteError] unwraps to.
// The two call kinds keep the names protocol version 1 started with, so a
// worker and a server of different releases still agree on them.
const (
	kindCanceled       = "canceled"
	kindDeadline       = "deadline"
	kindUnknownCall    = "unknown_capability"
	kindUndeclaredCall = "undeclared_capability"
	kindNotFound       = "not_found"
	kindForbidden      = "forbidden"
	kindRedirect       = "redirect"
)

// maxErrorMessage caps the message an error carries over the wire.
const maxErrorMessage = 8 << 10

func encodeError(err error) *wireError {
	w := &wireError{Message: err.Error()}
	if len(w.Message) > maxErrorMessage {
		w.Message = w.Message[:maxErrorMessage] + "…"
	}
	var redirect *gosolid.RedirectError
	switch {
	case errors.As(err, &redirect):
		w.Kind = kindRedirect
	case errors.Is(err, gosolid.ErrUnknownCall):
		w.Kind = kindUnknownCall
	case errors.Is(err, gosolid.ErrUndeclaredCall):
		w.Kind = kindUndeclaredCall
	case errors.Is(err, context.DeadlineExceeded):
		w.Kind = kindDeadline
	case errors.Is(err, context.Canceled):
		w.Kind = kindCanceled
	default:
		// Any other code already is what an unknown kind gives.
		switch gosolid.LoaderErrorCode(err) {
		case gosolid.ErrCodeNotFound:
			w.Kind = kindNotFound
		case gosolid.ErrCodeForbidden:
			w.Kind = kindForbidden
		}
	}
	var b interface{ Busy() bool }
	w.Busy = errors.Is(err, gosolid.ErrRuntimeBusy) || (errors.As(err, &b) && b.Busy())
	return w
}

// RemoteError is an error that crossed the socket: a failed render on the
// client side, or a failed loader on the worker side. It matches with
// errors.Is the sentinel the original error matched, among
// context.Canceled, context.DeadlineExceeded,
// [gosolid.ErrUnknownCall], [gosolid.ErrUndeclaredCall] and
// [gosolid.ErrNotFound], or Status(403) for a 401 or 403 stop, and its Busy method reports a busy runtime, so a [gosolid.App] answers
// 503 for a worker whose engines are all in use. A loader's redirect matches
// [gosolid.RedirectError] with errors.As, without its Location: only the app
// sends it.
type RemoteError struct {
	// Message is the original error's message.
	Message string
	kind    string
	busy    bool
}

func (w *wireError) err() *RemoteError {
	return &RemoteError{Message: w.Message, kind: w.Kind, busy: w.Busy}
}

func (e *RemoteError) Error() string { return e.Message }

// Busy reports whether the runtime on the other side had no free engine.
func (e *RemoteError) Busy() bool { return e.busy }

// Unwrap returns the sentinel the original error matched, or nil.
func (e *RemoteError) Unwrap() error {
	switch e.kind {
	case kindCanceled:
		return context.Canceled
	case kindDeadline:
		return context.DeadlineExceeded
	case kindUnknownCall:
		return gosolid.ErrUnknownCall
	case kindUndeclaredCall:
		return gosolid.ErrUndeclaredCall
	case kindNotFound:
		return gosolid.ErrNotFound
	case kindForbidden:
		return gosolid.Status(http.StatusForbidden)
	case kindRedirect:
		return &gosolid.RedirectError{}
	}
	return nil
}
