package main

import (
	"bytes"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestBuild(t *testing.T) {
	dir := t.TempDir()
	config := filepath.Join(dir, "solidgo.yaml")
	writeFile(t, config, "go:\n  pkg: ./cmd/api\nweb:\n  dir: web\n")
	out := filepath.Join(dir, "out", "server")
	defaultOut := filepath.Join(dir, "bin", "server"+exeSuffix())

	const (
		webBuild = "run bun run build"
		goBuild  = "run go build -o $OUT ./cmd/api"
	)
	tests := []struct {
		name    string
		args    []string
		genErr  error
		failOn  string // the command name whose Run fails
		code    int
		want    []string
		stderr  string
		replace string
	}{
		{"all steps", nil, nil, "", 0, []string{"gen", webBuild, goBuild}, "", defaultOut},
		{"--out", []string{"--out", out}, nil, "", 0, []string{"gen", webBuild, goBuild}, "", out},
		{"--skip-gen", []string{"--skip-gen"}, nil, "", 0, []string{webBuild, goBuild}, "", defaultOut},
		{"--skip-web", []string{"--skip-web"}, nil, "", 0, []string{"gen", goBuild}, "", defaultOut},
		{"skip both", []string{"--skip-gen", "--skip-web"}, nil, "", 0, []string{goBuild}, "", defaultOut},
		{"gen fails", nil, errors.New("bad package"), "", 1, []string{"gen"}, "solidgo build: gen: bad package", defaultOut},
		{"web fails", nil, nil, "bun", 1, []string{"gen", webBuild}, "solidgo build: bun run build in ", defaultOut},
		{"go fails", nil, nil, "go", 1, []string{"gen", webBuild, goBuild}, "solidgo build: go build: exit status 1", defaultOut},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := &fakeRunner{replace: []string{tt.replace, "$OUT"}}
			r.runErr = func(spec procSpec) error {
				if spec.name == tt.failOn {
					return errors.New("exit status 1")
				}
				return nil
			}
			var stdout, stderr bytes.Buffer
			env := buildEnv{runner: r, gen: r.gen(func() error { return tt.genErr }), stdout: &stdout, stderr: &stderr}
			args := append([]string{"--config", config}, tt.args...)
			if code := build(t.Context(), args, env); code != tt.code {
				t.Errorf("exit code %d, want %d; stderr:\n%s", code, tt.code, stderr.String())
			}
			if got := r.log(); !reflect.DeepEqual(got, tt.want) {
				t.Errorf("log = %q, want %q", got, tt.want)
			}
			if !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("stderr = %q, want it to contain %q", stderr.String(), tt.stderr)
			}
			// A successful build prints one progress line per step, and nothing else.
			if tt.code == 0 {
				var steps []string
				for _, line := range strings.Split(strings.TrimSuffix(stderr.String(), "\n"), "\n") {
					steps = append(steps, strings.ReplaceAll(strings.TrimPrefix(line, "solidgo build: "), tt.replace, "$OUT"))
				}
				want := make([]string, len(tt.want))
				for i, w := range tt.want {
					want[i] = strings.TrimPrefix(w, "run ")
				}
				if !reflect.DeepEqual(steps, want) {
					t.Errorf("progress = %q, want %q", steps, want)
				}
			}
			if tt.code == 0 && !strings.HasPrefix(stdout.String(), "built ") {
				t.Errorf("stdout = %q", stdout.String())
			}
		})
	}
}

func TestBuildRunsInConfiguredDirs(t *testing.T) {
	dir := t.TempDir()
	r := &fakeRunner{}
	var dirs []string
	r.runErr = func(spec procSpec) error {
		dirs = append(dirs, spec.dir)
		return nil
	}
	var stdout, stderr bytes.Buffer
	env := buildEnv{runner: r, gen: r.gen(nil), stdout: &stdout, stderr: &stderr}
	args := []string{"--dir", dir, "--web-dir", filepath.Join(dir, "web"), "--skip-gen"}
	if code := build(t.Context(), args, env); code != 0 {
		t.Fatalf("exit code %d, stderr:\n%s", code, stderr.String())
	}
	if want := []string{filepath.Join(dir, "web"), dir}; !reflect.DeepEqual(dirs, want) {
		t.Errorf("dirs = %q, want %q", dirs, want)
	}
}

func TestParseBuildFlagsErrors(t *testing.T) {
	tests := []struct {
		name   string
		args   []string
		code   int
		stderr string
	}{
		{"positional", []string{"x"}, 2, `unexpected argument "x"`},
		{"pattern", []string{"--pkg", "./..."}, 2, "must be one directory"},
		{"help", []string{"-h"}, 0, "-skip-web"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stderr bytes.Buffer
			if _, code := parseBuildFlags(tt.args, &stderr); code != tt.code {
				t.Errorf("exit code %d, want %d", code, tt.code)
			}
			if !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("stderr = %q, want it to contain %q", stderr.String(), tt.stderr)
			}
		})
	}
}
