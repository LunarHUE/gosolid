//go:build cgo

package clib

import (
	"os"
	"regexp"
	"testing"
)

func TestVersionMatchesHeader(t *testing.T) {
	h, err := os.ReadFile("quickjs.h")
	if err != nil {
		t.Fatal(err)
	}
	part := func(name string) string {
		m := regexp.MustCompile(`#define QJS_VERSION_` + name + `\s+(\S+)`).FindSubmatch(h)
		if m == nil {
			t.Fatalf("quickjs.h has no QJS_VERSION_%s", name)
		}
		return string(m[1])
	}
	got := part("MAJOR") + "." + part("MINOR") + "." + part("PATCH")
	if suffix := part("SUFFIX"); suffix != `""` {
		t.Errorf("quickjs.h is a prerelease (suffix %s)", suffix)
	}
	if got != Version {
		t.Errorf("quickjs.h is %s, Version = %s", got, Version)
	}
}
