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
		{"no args", nil, 2, "", "Usage: gosolid"},
		{"help", []string{"help"}, 0, "Usage: gosolid", ""},
		{"--help", []string{"--help"}, 0, "Usage: gosolid", ""},
		{"help gen", []string{"help", "gen"}, 0, "gosolid gen: write capabilities.gen.d.ts", ""},
		{"help dev is gone", []string{"help", "dev"}, 2, "", `unknown command "dev"`},
		{"help unknown", []string{"help", "nope"}, 2, "", `unknown command "nope"`},
		{"help too many", []string{"help", "a", "b"}, 2, "", "usage: gosolid help"},
		{"version", []string{"version"}, 0, "gosolid ", ""},
		{"--version", []string{"--version"}, 0, "gosolid ", ""},
		{"version extra", []string{"version", "x"}, 2, "", "usage: gosolid version"},
		{"dev is gone", []string{"dev"}, 2, "", `unknown command "dev"`},
		{"gen extra arg", []string{"gen", "x"}, 2, "", `unexpected argument "x"`},
		{"gen bad flag", []string{"gen", "--nope"}, 2, "", "flag provided but not defined"},
		{"help stop", []string{"help", "stop"}, 0, "gosolid stop: stop the dev server", ""},
		{"stop extra arg", []string{"stop", "x"}, 2, "", `unexpected argument "x"`},
		{"stop bad timeout", []string{"stop", "--timeout", "0s"}, 2, "", "--timeout must be positive"},
		{"stop --help", []string{"stop", "--help"}, 0, "", "Usage: gosolid stop"},
		{"build is gone", []string{"build"}, 2, "", `unknown command "build"`},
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

func TestUsageListsTheCommands(t *testing.T) {
	var b bytes.Buffer
	usage(&b)
	var names []string
	for _, c := range commands() {
		names = append(names, c.name)
	}
	if got := strings.Join(names, " "); got != "gen stop version help" {
		t.Errorf("commands = %q, want gen, stop, version and help", got)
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
