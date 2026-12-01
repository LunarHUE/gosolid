package main

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

// moduleRoot is the go/ directory, relative to this package.
const moduleRoot = "../.."

const appPkg = "codegen/testdata/analyze/app"

func TestGenAnalyzeApp(t *testing.T) {
	want, err := os.ReadFile(filepath.Join(moduleRoot, "codegen", "testdata", "analyze.gen.ts"))
	if err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "web", "capabilities.gen.ts")
	args := []string{"--dir", moduleRoot, "--pkg", appPkg, "--out", out}

	var stdout, stderr bytes.Buffer
	if code := gen(t.Context(), args, &stdout, &stderr); code != 0 {
		t.Fatalf("exit code %d, stderr:\n%s", code, stderr.String())
	}
	if got := stdout.String(); got != "wrote "+out+"\n" {
		t.Errorf("stdout = %q", got)
	}
	got, err := os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("output differs from codegen/testdata/analyze.gen.ts:\n%s", got)
	}

	// Push the mtime into the past so a rewrite would be visible.
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	if err := os.Chtimes(out, old, old); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	if code := gen(t.Context(), args, &stdout, &stderr); code != 0 {
		t.Fatalf("second run: exit code %d, stderr:\n%s", code, stderr.String())
	}
	if got := stdout.String(); got != "unchanged "+out+"\n" {
		t.Errorf("second run stdout = %q", got)
	}
	info, err := os.Stat(out)
	if err != nil {
		t.Fatal(err)
	}
	if !info.ModTime().Equal(old) {
		t.Errorf("second run changed the mtime: %v, want %v", info.ModTime(), old)
	}
}

func TestGenUsesConfig(t *testing.T) {
	root, err := filepath.Abs(moduleRoot)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	config := filepath.Join(dir, "conf", "solidgo.yaml")
	writeFile(t, config, "go:\n  dir: \""+filepath.ToSlash(root)+"\"\n  pkg: ./"+appPkg+"\nweb:\n  dir: ../web\n")

	var stdout, stderr bytes.Buffer
	if code := gen(t.Context(), []string{"--config", config}, &stdout, &stderr); code != 0 {
		t.Fatalf("exit code %d, stderr:\n%s", code, stderr.String())
	}
	out := filepath.Join(dir, "web", "src", "capabilities.gen.ts")
	if _, err := os.Stat(out); err != nil {
		t.Errorf("no output at %s: %v", out, err)
	}
}

func TestGenErrors(t *testing.T) {
	dir := t.TempDir()
	badConfig := filepath.Join(dir, "bad.yaml")
	writeFile(t, badConfig, "web:\n  vite_port: x\n")
	out := filepath.Join(dir, "out.ts")
	tests := []struct {
		name   string
		args   []string
		code   int
		stderr string
	}{
		{"not a package", []string{"--dir", dir, "--out", out}, 1, "solidgo gen: analyze "},
		{"missing config", []string{"--config", filepath.Join(dir, "nope.yaml")}, 1, "nope.yaml"},
		{"bad config", []string{"--config", badConfig}, 1, "bad.yaml:2: web.vite_port"},
		{"pattern", []string{"--pkg", "./...", "--out", out}, 2, "must be one directory"},
		{"bad interval", []string{"--interval", "0s"}, 2, "--interval must be positive"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			if code := gen(t.Context(), tt.args, &stdout, &stderr); code != tt.code {
				t.Errorf("exit code %d, want %d", code, tt.code)
			}
			if !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("stderr = %q, want it to contain %q", stderr.String(), tt.stderr)
			}
		})
	}
	if _, err := os.Stat(out); err == nil {
		t.Error("a failed run wrote the output file")
	}
}

func TestGenHelp(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := gen(t.Context(), []string{"-h"}, &stdout, &stderr); code != 0 {
		t.Errorf("exit code %d", code)
	}
	if !strings.Contains(stderr.String(), "--watch") && !strings.Contains(stderr.String(), "-watch") {
		t.Errorf("help does not list --watch:\n%s", stderr.String())
	}
}

func TestScanSources(t *testing.T) {
	root := t.TempDir()
	for _, f := range []string{
		"main.go", "main_test.go", "sub/x.go", "sub/README.md",
		"node_modules/pkg/y.go", ".git/z.go", ".solidgo/a.go", "dist/b.go",
		"templates/page.tmpl", "web/src/capabilities.gen.ts",
	} {
		writeFile(t, filepath.Join(root, filepath.FromSlash(f)), "x")
	}
	files, err := scanSources(root, []string{"templates/**/*.tmpl", "**/*.ts"}, filepath.Join(root, "web", "src", "capabilities.gen.ts"))
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for f := range files {
		got = append(got, f)
	}
	slices.Sort(got)
	want := []string{"main.go", "sub/x.go", "templates/page.tmpl"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("scanned %v, want %v", got, want)
	}
	if _, err := scanSources(filepath.Join(root, "missing"), nil, ""); err == nil {
		t.Error("no error for a missing root")
	}
}

// syncBuffer is a bytes.Buffer safe for one writer and one reader.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Minute)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

const watchAppSource = `package main

import (
	"context"

	"github.com/lunarhue/solidgo/go/solidgo"
)

type Out struct {
	%s string ` + "`json:\"%s\"`" + `
}

func main() {
	app := solidgo.New(nil)
	app.Handle("thing.get", solidgo.NewLoaderNoInput(func(context.Context) (Out, error) {
		return Out{}, nil
	}))
}
`

func watchApp(field string) string {
	return strings.Replace(strings.Replace(watchAppSource, "%s", field, 1), "%s", strings.ToLower(field), 1)
}

func TestGenWatch(t *testing.T) {
	root, err := filepath.Abs(moduleRoot)
	if err != nil {
		t.Fatal(err)
	}
	app := t.TempDir()
	writeFile(t, filepath.Join(app, "go.mod"), "module example.com/watchapp\n\ngo 1.26\n\n"+
		"require github.com/lunarhue/solidgo/go v0.0.0\n\n"+
		"replace github.com/lunarhue/solidgo/go => "+filepath.ToSlash(root)+"\n")
	mainGo := filepath.Join(app, "main.go")
	writeFile(t, mainGo, watchApp("First"))
	out := filepath.Join(app, "web", "src", "capabilities.gen.ts")

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	var stdout, stderr syncBuffer
	done := make(chan int, 1)
	go func() {
		done <- gen(ctx, []string{"--dir", app, "--out", out, "--watch", "--interval", "20ms"}, &stdout, &stderr)
	}()

	contains := func(s string) func() bool {
		return func() bool {
			b, err := os.ReadFile(out)
			return err == nil && bytes.Contains(b, []byte(s))
		}
	}
	waitFor(t, "the first generation", contains("first: string"))

	// Edits to tests and to unwatched directories don't regenerate.
	writeFile(t, filepath.Join(app, "main_test.go"), "package main\n")
	writeFile(t, filepath.Join(app, "node_modules", "x.go"), "package x\n")
	time.Sleep(200 * time.Millisecond)
	if n := strings.Count(stdout.String(), "wrote "); n != 1 {
		t.Errorf("wrote %d times before the edit, want 1; stdout:\n%s", n, stdout.String())
	}

	writeFile(t, mainGo, watchApp("SecondField"))
	waitFor(t, "regeneration after the edit", contains("secondfield: string"))
	if got := stdout.String(); strings.Count(got, "wrote ") != 2 {
		t.Errorf("stdout = %q, want two writes", got)
	}

	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("exit code %d after cancel, stderr:\n%s", code, stderr.String())
		}
	case <-time.After(10 * time.Second):
		t.Fatal("gen --watch did not exit after cancel")
	}
	if s := stderr.String(); s != "" {
		t.Errorf("stderr = %q", s)
	}
}
