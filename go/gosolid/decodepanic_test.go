package gosolid_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lunarhue/gosolid/go/gosolid"
)

const panicDetail = "secret panic detail"

// panicInput decodes {"id": ...} and panics on the id "panic".
type panicInput struct{ ID string }

func (p *panicInput) UnmarshalJSON(b []byte) error {
	var v struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	if v.ID == "panic" {
		panic(panicDetail)
	}
	p.ID = v.ID
	return nil
}

type hiddenFields struct {
	ID string `json:"id"`
}

// embeddedInput makes encoding/json itself panic when "nested" is an object.
type embeddedInput struct {
	*hiddenFields `json:"nested"`
}

// checkDecodePanic checks that err is an error without the panic's text.
func checkDecodePanic(t *testing.T, err error) {
	t.Helper()
	if err == nil {
		t.Fatal("err = nil, want an error")
	}
	for _, detail := range []string{panicDetail, "reflect", "panic"} {
		if strings.Contains(err.Error(), detail) {
			t.Errorf("err = %q, which exposes %q", err, detail)
		}
	}
}

func TestDecodeStrictJSONPanic(t *testing.T) {
	var ok panicInput
	if err := gosolid.DecodeStrictJSON(strings.NewReader(`{"id":"m1"}`), &ok, gosolid.Limits{}); err != nil || ok.ID != "m1" {
		t.Errorf("normal input: got %+v, %v", ok, err)
	}
	checkDecodePanic(t, gosolid.DecodeStrictJSON(strings.NewReader(`{"id":"panic"}`), new(panicInput), gosolid.Limits{}))
	checkDecodePanic(t, gosolid.DecodeStrictJSON(strings.NewReader(`{"nested":{"id":"m1"}}`), new(embeddedInput), gosolid.Limits{}))
}

func TestInputDecodePanicIsBadInput(t *testing.T) {
	app := mustNew(t)
	calls := 0
	app.Handle("custom", gosolid.NewLoader(func(_ context.Context, in panicInput) (string, error) {
		calls++
		return in.ID, nil
	}))
	app.Handle("embedded", gosolid.NewLoader(func(context.Context, embeddedInput) (string, error) {
		calls++
		return "", nil
	}))
	app.Use("rule", gosolid.NewMiddleware(func(_ context.Context, _ *http.Request, rule panicInput) (string, string, error) {
		calls++
		return rule.ID, rule.ID, nil
	}))
	ctx := t.Context()
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)

	if out, err := app.Call(ctx, "custom", json.RawMessage(`{"id":"m1"}`)); err != nil || out != "m1" {
		t.Errorf("loader with normal input: got %v, %v", out, err)
	}
	if _, err := app.RunMiddleware(ctx, "rule", r, json.RawMessage(`{"id":"m1"}`)); err != nil {
		t.Errorf("middleware with a normal rule: %v", err)
	}
	if calls != 2 {
		t.Fatalf("handlers ran %d times on normal input, want 2", calls)
	}

	for name, call := range map[string]func() error{
		"loader": func() error {
			_, err := app.Call(ctx, "custom", json.RawMessage(`{"id":"panic"}`))
			return err
		},
		"embedded pointer": func() error {
			_, err := app.Call(ctx, "embedded", json.RawMessage(`{"nested":{"id":"m1"}}`))
			return err
		},
		"middleware": func() error {
			_, err := app.RunMiddleware(ctx, "rule", r, json.RawMessage(`{"id":"panic"}`))
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			err := call()
			checkDecodePanic(t, err)
			if !errors.Is(err, gosolid.ErrBadInput) {
				t.Errorf("err = %v, want ErrBadInput", err)
			}
		})
	}
	if calls != 2 {
		t.Errorf("a handler ran after its input failed to decode")
	}
}

func TestHandlerPanicIsNotRecovered(t *testing.T) {
	app := mustNew(t)
	app.Handle("boom", gosolid.NewLoader(func(context.Context, panicInput) (string, error) {
		panic(panicDetail)
	}))
	app.Use("boom", gosolid.NewMiddleware(func(context.Context, *http.Request, panicInput) (string, string, error) {
		panic(panicDetail)
	}))
	ctx := t.Context()
	r := httptest.NewRequestWithContext(ctx, http.MethodGet, "/", http.NoBody)
	in := json.RawMessage(`{"id":"m1"}`)

	for name, call := range map[string]func(){
		"loader":     func() { _, _ = app.Call(ctx, "boom", in) },
		"middleware": func() { _, _ = app.RunMiddleware(ctx, "boom", r, in) },
	} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if p := recover(); p != panicDetail {
					t.Errorf("recovered %v, want the handler's own panic", p)
				}
			}()
			call()
		})
	}
}
