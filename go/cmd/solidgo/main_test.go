package main

import (
	"bytes"
	"strings"
	"testing"
)

func TestRun(t *testing.T) {
	tests := []struct {
		name       string
		args       []string
		wantCode   int
		wantStdout string
		wantStderr string
	}{
		{"no args", nil, 2, "", "Usage: solidgo"},
		{"help", []string{"help"}, 0, "Usage: solidgo", ""},
		{"--help", []string{"--help"}, 0, "Usage: solidgo", ""},
		{"help dev", []string{"help", "dev"}, 0, "solidgo dev: run the Go server", ""},
		{"help unknown", []string{"help", "nope"}, 2, "", `unknown command "nope"`},
		{"help too many", []string{"help", "a", "b"}, 2, "", "usage: solidgo help"},
		{"version", []string{"version"}, 0, "solidgo ", ""},
		{"--version", []string{"--version"}, 0, "solidgo ", ""},
		{"version extra", []string{"version", "x"}, 2, "", "usage: solidgo version"},
		{"dev extra arg", []string{"dev", "x"}, 2, "", `unexpected argument "x"`},
		{"dev bad flag", []string{"dev", "--nope"}, 2, "", "flag provided but not defined"},
		{"gen extra arg", []string{"gen", "x"}, 2, "", `unexpected argument "x"`},
		{"gen bad flag", []string{"gen", "--nope"}, 2, "", "flag provided but not defined"},
		{"build extra arg", []string{"build", "x"}, 2, "", `unexpected argument "x"`},
		{"build bad flag", []string{"build", "--nope"}, 2, "", "flag provided but not defined"},
		{"unknown", []string{"frob"}, 2, "", `unknown command "frob"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tt.args, &stdout, &stderr)
			if code != tt.wantCode {
				t.Errorf("exit code = %d, want %d", code, tt.wantCode)
			}
			if !strings.Contains(stdout.String(), tt.wantStdout) || (tt.wantStdout == "" && stdout.Len() > 0) {
				t.Errorf("stdout = %q, want it to contain %q", stdout.String(), tt.wantStdout)
			}
			if !strings.Contains(stderr.String(), tt.wantStderr) || (tt.wantStderr == "" && stderr.Len() > 0) {
				t.Errorf("stderr = %q, want it to contain %q", stderr.String(), tt.wantStderr)
			}
		})
	}
}

func TestUsageListsEveryCommand(t *testing.T) {
	var b bytes.Buffer
	usage(&b)
	for _, c := range commands() {
		if !strings.Contains(b.String(), "  "+c.name+" ") {
			t.Errorf("usage is missing %q:\n%s", c.name, b.String())
		}
	}
}

func TestResolveVersion(t *testing.T) {
	old := version
	t.Cleanup(func() { version = old })
	version = "v1.2.3"
	if got := resolveVersion(); got != "v1.2.3" {
		t.Errorf("resolveVersion = %q", got)
	}
	version = ""
	if got := resolveVersion(); got == "" {
		t.Error("resolveVersion is empty without ldflags")
	}
}
