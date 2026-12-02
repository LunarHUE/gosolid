package gosolid

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestBrowserGlobalHint(t *testing.T) {
	for _, name := range []string{"window", "document", "navigator", "localStorage", "sessionStorage"} {
		err := fmt.Errorf("render: %w", errors.New("quickjs: ReferenceError: "+name+" is not defined\n    at Chart (ssr.js:120:5)"))
		hint := browserGlobalHint(err)
		if !strings.HasPrefix(hint, name+" exists only in the browser") || !strings.Contains(hint, "clientOnly()") || strings.Contains(hint, "\n") {
			t.Errorf("%s: hint = %q", name, hint)
		}
	}
	if hint := browserGlobalHint(errors.New("quickjs: ReferenceError: 'document' is not defined")); !strings.HasPrefix(hint, "document ") {
		t.Errorf("quoted name: hint = %q", hint)
	}
	for _, err := range []error{
		nil,
		errors.New("quickjs: ReferenceError: foo is not defined"),
		errors.New("quickjs: TypeError: window.foo is not a function"),
	} {
		if hint := browserGlobalHint(err); hint != "" {
			t.Errorf("%v: hint = %q, want none", err, hint)
		}
	}
}
