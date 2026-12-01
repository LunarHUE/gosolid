package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestParseConfigSpecExample(t *testing.T) {
	// The example from docs/SPEC.md, section 7.
	src := `go:
  dir: .                 # Go module root (default: ".")
  pkg: ./cmd/api         # package to build & run (default: ".")
  args: ["--addr", ":8080"]
  watch: ["**/*.go"]     # optional extra watch globs

web:
  dir: ./web             # directory containing vite.config.ts (default: ".")
  vite_port: 5173        # internal Vite dev port proxied by Go

codegen:
  out: ./web/src/capabilities.gen.ts
`
	got, err := parseConfig("solidgo.yaml", []byte(src))
	if err != nil {
		t.Fatal(err)
	}
	want := Config{
		Go:      GoConfig{Dir: ".", Pkg: "./cmd/api", Args: []string{"--addr", ":8080"}, Watch: []string{"**/*.go"}},
		Web:     WebConfig{Dir: "./web", VitePort: 5173},
		Codegen: CodegenConfig{Out: "./web/src/capabilities.gen.ts"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
}

func TestParseConfig(t *testing.T) {
	tests := []struct {
		name string
		src  string
		want func(*Config)
	}{
		{"empty file", "", func(*Config) {}},
		{"only comments", "# nothing here\n\n   # indented\n", func(*Config) {}},
		{"document marker", "---\nweb:\n  vite_port: 3000\n", func(c *Config) { c.Web.VitePort = 3000 }},
		{"empty section", "go:\nweb:\n  dir: web\n", func(c *Config) { c.Web.Dir = "web" }},
		{
			"block lists",
			"go:\n  args:\n    - --addr\n    - \":8080\"   # quoted\n  watch:\n  - 'templates/**/*.tmpl'\n  - \"*.sql\"\n",
			func(c *Config) {
				c.Go.Args = []string{"--addr", ":8080"}
				c.Go.Watch = []string{"templates/**/*.tmpl", "*.sql"}
			},
		},
		{"empty block list", "go:\n  args:\n  pkg: ./api\n", func(c *Config) { c.Go.Args = []string{}; c.Go.Pkg = "./api" }},
		{"empty inline list", "go:\n  args: []\n", func(c *Config) { c.Go.Args = []string{} }},
		{
			"inline list quoting",
			`go:
  args: [plain, 'it''s', "tab\there", "a, b", "# not a comment"]
`,
			func(c *Config) { c.Go.Args = []string{"plain", "it's", "tab\there", "a, b", "# not a comment"} },
		},
		{"quoted scalars", "go:\n  dir: \"my app\"\n  pkg: 'cmd/#1'\n", func(c *Config) { c.Go.Dir = "my app"; c.Go.Pkg = "cmd/#1" }},
		{"hash without space", "codegen:\n  out: gen/a#b.ts # comment\n", func(c *Config) { c.Codegen.Out = "gen/a#b.ts" }},
		{"crlf", "web:\r\n  vite_port: 4000\r\n", func(c *Config) { c.Web.VitePort = 4000 }},
		{"four-space indent", "web:\n    dir: site\n    vite_port: 5174\n", func(c *Config) { c.Web.Dir = "site"; c.Web.VitePort = 5174 }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := parseConfig("solidgo.yaml", []byte(tt.src))
			if err != nil {
				t.Fatal(err)
			}
			want := DefaultConfig()
			tt.want(&want)
			if !reflect.DeepEqual(got, want) {
				t.Errorf("got %+v\nwant %+v", got, want)
			}
		})
	}
}

func TestParseConfigErrors(t *testing.T) {
	tests := []struct {
		name string
		src  string
		want string
	}{
		{"unknown section", "go:\n  dir: .\nserver:\n  port: 1\n", `solidgo.yaml:3: unknown section "server" (want go, web or codegen)`},
		{"unknown key", "go:\n  dir: .\n  binary: x\n", `solidgo.yaml:3: unknown key "binary" in section "go" (want dir, pkg, args or watch)`},
		{"invalid port", "web:\n  vite_port: http\n", `solidgo.yaml:2: web.vite_port must be a port number from 1 to 65535, got "http"`},
		{"port out of range", "web:\n  vite_port: 70000\n", `solidgo.yaml:2: web.vite_port must be a port number`},
		{"port zero", "web:\n  vite_port: 0\n", `solidgo.yaml:2: web.vite_port must be a port number`},
		{"quoted port", "web:\n  vite_port: \"5173\"\n", `solidgo.yaml:2: web.vite_port must be a port number`},
		{"duplicate key", "go:\n  dir: a\n  dir: b\n", `solidgo.yaml:3: duplicate key "dir" in section "go"`},
		{"duplicate section", "go:\n  dir: a\ngo:\n", `solidgo.yaml:3: duplicate section "go"`},
		{"section with value", "go: .\n", `solidgo.yaml:1: section "go" must hold indented key: value lines`},
		{"key outside section", "  dir: .\n", `solidgo.yaml:1: unexpected indentation`},
		{"inconsistent indent", "go:\n  dir: .\n    pkg: x\n", `solidgo.yaml:3: inconsistent indentation: want 2 spaces, got 4`},
		{"tab indent", "go:\n\tdir: .\n", `solidgo.yaml:2: tabs are not allowed`},
		{"missing colon", "go:\n  dir\n", `solidgo.yaml:2: expected key: value`},
		{"list for scalar", "go:\n  dir: [a]\n", `solidgo.yaml:2: go.dir: unsupported value [a]`},
		{"scalar for list", "go:\n  args: --addr\n", `solidgo.yaml:2: go.args must be a list`},
		{"empty scalar", "go:\n  dir:\n", `solidgo.yaml:2: go.dir needs a value`},
		{"empty quoted scalar", "go:\n  dir: \"\"\n", `solidgo.yaml:2: go.dir must not be empty`},
		{"unterminated quote", "go:\n  dir: \"abc\n", `solidgo.yaml:2: unterminated "-quoted string`},
		{"bad single quote", "go:\n  dir: 'a'b'c'\n", `solidgo.yaml:2: go.dir: invalid single-quoted string`},
		{"nested mapping", "go:\n  dir: a: b\n", `solidgo.yaml:2: go.dir: nested mappings are not supported`},
		{"trailing comma", "go:\n  args: [a, ]\n", `solidgo.yaml:2: go.args: empty list item`},
		{"nested list", "go:\n  args: [[a]]\n", `solidgo.yaml:2: go.args: nested lists`},
		{"unterminated list", "go:\n  args: [a, b\n", `solidgo.yaml:2: go.args: unterminated list`},
		{"stray list item", "go:\n  dir: .\n  - x\n", `solidgo.yaml:3: unexpected list item`},
		{"list item outdented", "go:\n  args:\n- x\n", `solidgo.yaml:3: list item is indented less than its key`},
		{"bad glob inline", "go:\n  watch: [\"[\"]\n", `solidgo.yaml:2: go.watch: invalid glob`},
		{"bad glob block", "go:\n  watch:\n    - \"a/[\"\nweb:\n", `solidgo.yaml:4: go.watch: invalid glob`},
		{"absolute glob", "go:\n  watch: [/etc/*.go]\n", `solidgo.yaml:2: go.watch: glob "/etc/*.go" must be relative`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := parseConfig("solidgo.yaml", []byte(tt.src))
			if err == nil {
				t.Fatalf("no error, want %q", tt.want)
			}
			if !strings.HasPrefix(err.Error(), tt.want) {
				t.Errorf("error = %q, want prefix %q", err, tt.want)
			}
		})
	}
}

func TestDefaultConfig(t *testing.T) {
	c := DefaultConfig()
	if c.Go.Dir != "." || c.Go.Pkg != "." || c.Web.Dir != "." || c.Web.VitePort != 5173 || c.Codegen.Out != "" {
		t.Errorf("DefaultConfig = %+v", c)
	}
}

func TestLoadConfigResolvesPaths(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "proj", "solidgo.yaml")
	writeFile(t, path, "go:\n  dir: ./server\n  pkg: ./cmd/api\nweb:\n  dir: ../web\ncodegen:\n  out: gen/caps.ts\n")
	cfg, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	proj := filepath.Join(root, "proj")
	if want := filepath.Join(proj, "server"); cfg.Go.Dir != want {
		t.Errorf("Go.Dir = %q, want %q", cfg.Go.Dir, want)
	}
	if want := filepath.Join(proj, "server", "cmd", "api"); cfg.PkgDir() != want {
		t.Errorf("PkgDir = %q, want %q", cfg.PkgDir(), want)
	}
	if want := filepath.Join(root, "web"); cfg.Web.Dir != want {
		t.Errorf("Web.Dir = %q, want %q", cfg.Web.Dir, want)
	}
	if want := filepath.Join(proj, "gen", "caps.ts"); cfg.Codegen.Out != want {
		t.Errorf("Codegen.Out = %q, want %q", cfg.Codegen.Out, want)
	}
}

func TestLoadConfigDefaultOut(t *testing.T) {
	root := t.TempDir()
	path := filepath.Join(root, "solidgo.yaml")
	writeFile(t, path, "web:\n  dir: ./web\n")
	cfg, err := LoadConfig(path)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(root, "web", "src", "capabilities.gen.ts"); cfg.Codegen.Out != want {
		t.Errorf("Codegen.Out = %q, want %q", cfg.Codegen.Out, want)
	}
}

func TestLoadConfigErrorNamesFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "custom.yaml")
	writeFile(t, path, "web:\n  vite_port: -1\n")
	_, err := LoadConfig(path)
	if err == nil || !strings.HasPrefix(err.Error(), path+":2: ") {
		t.Errorf("error = %v, want it to start with %s:2:", err, path)
	}
}

func TestLoadConfigOrDefault(t *testing.T) {
	t.Run("no file", func(t *testing.T) {
		dir := t.TempDir()
		t.Chdir(dir)
		cfg, err := loadConfigOrDefault("")
		if err != nil {
			t.Fatal(err)
		}
		wd, _ := os.Getwd()
		want := DefaultConfig().resolve(wd)
		if !reflect.DeepEqual(cfg, want) {
			t.Errorf("got %+v, want %+v", cfg, want)
		}
		if cfg.Codegen.Out != filepath.Join(wd, "src", "capabilities.gen.ts") {
			t.Errorf("Codegen.Out = %q", cfg.Codegen.Out)
		}
	})
	t.Run("file in cwd", func(t *testing.T) {
		dir := t.TempDir()
		writeFile(t, filepath.Join(dir, ConfigFile), "web:\n  vite_port: 6000\n")
		t.Chdir(dir)
		cfg, err := loadConfigOrDefault("")
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Web.VitePort != 6000 {
			t.Errorf("VitePort = %d", cfg.Web.VitePort)
		}
	})
	t.Run("bad file in cwd", func(t *testing.T) {
		dir := t.TempDir()
		writeFile(t, filepath.Join(dir, ConfigFile), "nope:\n")
		t.Chdir(dir)
		if _, err := loadConfigOrDefault(""); err == nil {
			t.Error("no error for an invalid solidgo.yaml")
		}
	})
	t.Run("missing explicit file", func(t *testing.T) {
		t.Chdir(t.TempDir())
		if _, err := loadConfigOrDefault("missing.yaml"); err == nil {
			t.Error("no error for a missing --config file")
		}
	})
}

func TestMatchGlob(t *testing.T) {
	tests := []struct {
		glob, name string
		want       bool
	}{
		{"**/*.go", "main.go", true},
		{"**/*.go", "a/b/c.go", true},
		{"./**/*.go", "a/c.go", true},
		{"*.go", "a/c.go", false},
		{"templates/**", "templates/a/b.tmpl", true},
		{"templates/**", "other/a.tmpl", false},
		{"a/**/b/*.sql", "a/b/x.sql", true},
		{"a/**/b/*.sql", "a/x/y/b/x.sql", true},
		{"a/**/b/*.sql", "a/x/y/c/x.sql", false},
		{"*.sql", "schema.sql", true},
	}
	for _, tt := range tests {
		if got := matchGlob(tt.glob, tt.name); got != tt.want {
			t.Errorf("matchGlob(%q, %q) = %v, want %v", tt.glob, tt.name, got, tt.want)
		}
	}
}
