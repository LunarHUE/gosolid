package gosolid

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestDiagnoseRenderError(t *testing.T) {
	tests := []struct {
		name     string
		err      error
		wantCode string
		wantKind string
		wantGlob string
		wantSub  []string
	}{
		{
			name:     "browser global in component",
			err:      fmt.Errorf("render: %w", errors.New("quickjs: ReferenceError: window is not defined\n    at Chart (ssr.js:120:5)")),
			wantCode: "GS820",
			wantKind: "browser",
			wantGlob: "window",
			wantSub:  []string{"window exists only in the browser", "in Chart", "<ClientOnly>", "clientOnly()", "isServer"},
		},
		{
			name:     "browser global quoted with serverEffect frame",
			err:      errors.New("quickjs: ReferenceError: 'window' is not defined\n    at <anonymous> (ssr.js:120:5)\n    at serverEffect (ssr.js:42:9)"),
			wantCode: "GS820",
			wantKind: "browser",
			wantGlob: "window",
			wantSub:  []string{"Solid 2 runs the first function of createEffect()", "second function", "onSettled()"},
		},
		{
			name:     "browser global at bundle load",
			err:      errors.New("load bundle: quickjs: ReferenceError: 'document' is not defined\n    at <eval> (ssr.js:12:1)"),
			wantCode: "GS820",
			wantKind: "browser",
			wantGlob: "document",
			wantSub:  []string{"at import time", "clientOnly(() => import(...))", "*.client.tsx"},
		},
		{
			name:     "browser global inside node_modules package",
			err:      errors.New("quickjs: ReferenceError: ResizeObserver is not defined\n    at init (node_modules/@acme/charts/index.js:8:3)"),
			wantCode: "GS820",
			wantKind: "browser",
			wantGlob: "ResizeObserver",
			wantSub:  []string{"ResizeObserver exists only in the browser", "package @acme/charts"},
		},
		{
			name:     "node process",
			err:      errors.New("quickjs: ReferenceError: process is not defined\n    at App (ssr.js:5:1)"),
			wantCode: "GS821",
			wantKind: "node",
			wantGlob: "process",
			wantSub:  []string{"import.meta.env", "in App"},
		},
		{
			name:     "node Buffer",
			err:      errors.New("quickjs: ReferenceError: 'Buffer' is not defined"),
			wantCode: "GS821",
			wantKind: "node",
			wantGlob: "Buffer",
			wantSub:  []string{"Uint8Array", "TextEncoder"},
		},
		{
			name:     "web fetch",
			err:      errors.New("quickjs: ReferenceError: fetch is not defined"),
			wantCode: "GS822",
			wantKind: "web",
			wantGlob: "fetch",
			wantSub:  []string{"Go server function"},
		},
		{
			name:     "web Intl",
			err:      errors.New("quickjs: ReferenceError: 'Intl' is not defined"),
			wantCode: "GS822",
			wantKind: "web",
			wantGlob: "Intl",
			wantSub:  []string{"@lunarhue/gosolid-intl", "intl:"},
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			d, ok := DiagnoseRenderError(tc.err)
			if !ok {
				t.Fatalf("DiagnoseRenderError(%v) = false, want true", tc.err)
			}
			if d.Code != tc.wantCode || d.Kind != tc.wantKind || d.Global != tc.wantGlob {
				t.Fatalf("got (%s, %s, %s), want (%s, %s, %s)", d.Code, d.Kind, d.Global, tc.wantCode, tc.wantKind, tc.wantGlob)
			}
			if strings.Contains(d.Hint, "\n") {
				t.Errorf("hint contains newline: %q", d.Hint)
			}
			for _, sub := range tc.wantSub {
				if !strings.Contains(d.Hint, sub) {
					t.Errorf("hint %q missing %q", d.Hint, sub)
				}
			}
		})
	}

	for _, err := range []error{
		nil,
		errors.New("quickjs: ReferenceError: foo is not defined"),
		errors.New("quickjs: TypeError: window.foo is not a function"),
	} {
		if d, ok := DiagnoseRenderError(err); ok {
			t.Errorf("%v: got diagnosis %+v, want none", err, d)
		}
	}
}
