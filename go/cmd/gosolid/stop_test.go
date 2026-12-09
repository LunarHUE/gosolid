package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// project makes a Go module folder with .gosolid/tmp and returns it with
// the server and PID file paths.
func project(t *testing.T) (dir, binary, file string) {
	t.Helper()
	dir = t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, ".gosolid", "tmp"), 0o755); err != nil {
		t.Fatal(err)
	}
	return dir, filepath.Join(dir, ".gosolid", "tmp", "server"), filepath.Join(dir, filepath.FromSlash(pidFile))
}

func writeRecord(t *testing.T, file string, rec any) {
	t.Helper()
	data, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func runStopIn(t *testing.T, dir string, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code = run(append([]string{"stop", "--dir", dir}, args...), &out, &errOut)
	return code, out.String(), errOut.String()
}

func TestStopWithoutPIDFile(t *testing.T) {
	dir, _, _ := project(t)
	code, stdout, stderr := runStopIn(t, dir)
	if code != 0 || !strings.Contains(stdout, "no dev server recorded") || stderr != "" {
		t.Errorf("stop = %d, %q, %q", code, stdout, stderr)
	}
}

func TestStopRemovesAPIDFileItCantTrust(t *testing.T) {
	dir, binary, file := project(t)
	// This test's own PID, so a missed check would kill the test.
	self := os.Getpid()
	for _, content := range []any{
		"not json",
		map[string]any{},
		map[string]any{"pid": 0, "binary": binary},
		map[string]any{"pid": "12", "binary": binary},
		map[string]any{"pid": 12.5, "binary": binary},
		map[string]any{"pid": self, "binary": "server"},
		map[string]any{"pid": self, "binary": filepath.Join(dir, "server")},
		map[string]any{"pid": self, "binary": os.Args[0]},
	} {
		if s, ok := content.(string); ok {
			if err := os.WriteFile(file, []byte(s), 0o644); err != nil {
				t.Fatal(err)
			}
		} else {
			writeRecord(t, file, content)
		}
		outcome, _, err := stopServer(context.Background(), file, time.Second)
		if err != nil || outcome != stopInvalid {
			t.Errorf("%v: stopServer = %v, %v, want stopInvalid", content, outcome, err)
		}
		if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
			t.Errorf("%v: the PID file is still there", content)
		}
	}
	writeRecord(t, file, map[string]any{"pid": self, "binary": "/bin/sh"})
	code, stdout, _ := runStopIn(t, dir)
	if code != 0 || !strings.Contains(stdout, "it doesn't record a dev server") {
		t.Errorf("stop = %d, %q", code, stdout)
	}
}
