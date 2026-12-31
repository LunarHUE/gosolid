package codegen

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"go/importer"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

const appFixture = "testdata/analyze/app"

// newerExportData copies the export data file at path and bumps its
// unified export format version to one no Go release decodes, which is what
// gosolid sees when the go command on PATH is newer than the Go it was
// built with.
func newerExportData(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// The data section starts with "$$B\n" on its own line, then the
	// format byte 'u', then the version as a little-endian uint32.
	const marker = "\n$$B\nu"
	i := bytes.Index(data, []byte(marker))
	if i < 0 || len(data) < i+len(marker)+4 {
		t.Fatalf("%s: no unified export data section", path)
	}
	binary.LittleEndian.PutUint32(data[i+len(marker):], 99)
	out := filepath.Join(t.TempDir(), "newer.a")
	if err := os.WriteFile(out, data, 0o600); err != nil {
		t.Fatal(err)
	}
	return out
}

// listWith makes listPackages run go list and then edit what it reports,
// for the length of the test.
func listWith(t *testing.T, edit func(t *testing.T, pkgs map[string]*listedPackage, target *listedPackage)) {
	t.Helper()
	orig := listPackages
	t.Cleanup(func() { listPackages = orig })
	listPackages = func(ctx context.Context, dir string) (map[string]*listedPackage, *listedPackage, error) {
		pkgs, target, err := orig(ctx, dir)
		if err != nil {
			return nil, nil, err
		}
		edit(t, pkgs, target)
		return pkgs, target, nil
	}
}

// breakExportData points every package's export data at a copy with a
// newer format version.
func breakExportData(t *testing.T, pkgs map[string]*listedPackage) {
	t.Helper()
	var newer string
	for _, p := range pkgs {
		if p.Export == "" {
			continue
		}
		if newer == "" {
			newer = newerExportData(t, p.Export)
		}
		p.Export = newer
	}
	if newer == "" {
		t.Fatal("go list reported no export data")
	}
}

func goEnvVersion(t *testing.T, dir string) string {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "go", "env", "GOVERSION")
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(out))
}

// The decoder compiled into go/importer panics on export data newer than
// it knows. This is the panic gosolid gen used to die with.
func TestNewerExportDataPanicsInGcImporter(t *testing.T) {
	pkgs, _, err := goList(t.Context(), appFixture)
	if err != nil {
		t.Fatal(err)
	}
	newer := newerExportData(t, pkgs["fmt"].Export)
	imp := importer.ForCompiler(token.NewFileSet(), "gc", func(string) (io.ReadCloser, error) {
		return os.Open(newer)
	})
	defer func() {
		r := recover()
		if r == nil {
			t.Fatal("gc importer didn't panic on newer export data")
		}
		if !strings.Contains(fmt.Sprint(r), "greater than maximum supported version") {
			t.Fatalf("unexpected panic: %v", r)
		}
	}()
	_, _ = imp.Import("fmt")
}

func TestExportImporterRecoversDecodePanic(t *testing.T) {
	pkgs, _, err := goList(t.Context(), appFixture)
	if err != nil {
		t.Fatal(err)
	}
	breakExportData(t, pkgs)
	imp := newExportImporter(token.NewFileSet(), pkgs)
	pkg, err := imp.Import("fmt")
	if pkg != nil || err == nil {
		t.Fatalf("Import = %v, %v; want an error", pkg, err)
	}
	for _, want := range []string{`"fmt"`, "greater than maximum supported version"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error %q doesn't mention %s", err, want)
		}
	}
	if !errors.Is(imp.err, err) {
		t.Errorf("imp.err = %v, want %v", imp.err, err)
	}
	// Once export data has failed, every import fails the same way
	// without decoding anything.
	if _, err2 := imp.Import("io"); !errors.Is(err2, err) {
		t.Errorf("second Import error = %v, want %v", err2, err)
	}
}

func TestExportImporterMissingExportData(t *testing.T) {
	imp := newExportImporter(token.NewFileSet(), map[string]*listedPackage{
		"example.com/noexport": {ImportPath: "example.com/noexport"},
	})
	for _, path := range []string{"example.com/noexport", "example.com/unlisted"} {
		imp.err = nil
		if _, err := imp.Import(path); err == nil || !strings.Contains(err.Error(), "no export data") {
			t.Errorf("Import(%q) error = %v, want no export data", path, err)
		}
	}
	imp.err = nil
	if pkg, err := imp.Import("unsafe"); err != nil || pkg != types.Unsafe {
		t.Errorf("Import(unsafe) = %v, %v", pkg, err)
	}
}

// Regression test for #134: with export data gosolid can't decode,
// AnalyzeDirContext checks the dependencies from source and produces the
// same schema as the export data path.
func TestAnalyzeDirFallsBackToSource(t *testing.T) {
	want, err := AnalyzeDirContext(t.Context(), appFixture)
	if err != nil {
		t.Fatal(err)
	}
	listWith(t, func(t *testing.T, pkgs map[string]*listedPackage, _ *listedPackage) {
		breakExportData(t, pkgs)
	})
	got, err := AnalyzeDirContext(t.Context(), appFixture)
	if err != nil {
		t.Fatalf("AnalyzeDirContext with newer export data: %v", err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("source fallback schema differs from export data schema:\ngot  %+v\nwant %+v", got, want)
	}
}

// User code errors still come back as plain type errors when export data
// is readable.
func TestAnalyzeDirTypeErrorWithoutFallback(t *testing.T) {
	dir := t.TempDir()
	writeModule(t, dir, "package main\n\nvar x int = \"no\"\n\nfunc main() {}\n")
	_, err := AnalyzeDirContext(t.Context(), dir)
	if err == nil {
		t.Fatal("want a type error")
	}
	if strings.Contains(err.Error(), "gosolid was built with") {
		t.Errorf("type error blamed on the toolchain: %v", err)
	}
}

// When the source fallback can't check a dependency either, as when its
// syntax is newer than this binary's parser, the error names both Go
// versions instead of panicking.
func TestAnalyzeDirToolchainError(t *testing.T) {
	const dep = "github.com/lunarhue/gosolid/go/gosolid"
	newer := t.TempDir()
	if err := os.WriteFile(filepath.Join(newer, "newer.go"), []byte("package gosolid\n\nfunc f() { syntax from the future }\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	listWith(t, func(t *testing.T, pkgs map[string]*listedPackage, _ *listedPackage) {
		breakExportData(t, pkgs)
		p := pkgs[dep]
		if p == nil {
			t.Fatalf("go list didn't report %s", dep)
		}
		p.Dir, p.GoFiles, p.CgoFiles = newer, []string{"newer.go"}, nil
	})
	_, err := AnalyzeDirContext(t.Context(), appFixture)
	if err == nil {
		t.Fatal("want an error")
	}
	t.Log(err)
	for _, want := range []string{
		"gosolid was built with " + runtime.Version(),
		"the go command on PATH is " + goEnvVersion(t, appFixture),
		"greater than maximum supported version",
		"parsing " + dep,
	} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("error doesn't mention %q:\n%v", want, err)
		}
	}
}

func writeModule(t *testing.T, dir, main string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module example.com/m\n\ngo 1.26\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(main), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestSourceImporterSharesPackages(t *testing.T) {
	pkgs, _, err := goList(t.Context(), appFixture)
	if err != nil {
		t.Fatal(err)
	}
	imp := newSourceImporter(t.Context(), token.NewFileSet(), pkgs)
	fmtPkg, err := imp.Import("fmt")
	if err != nil {
		t.Fatal(err)
	}
	if again, err := imp.Import("fmt"); err != nil || again != fmtPkg {
		t.Errorf("second Import(fmt) = %p, %v; want cached %p", again, err, fmtPkg)
	}
	ioPkg, err := imp.Import("io")
	if err != nil {
		t.Fatal(err)
	}
	// fmt.Fprintf's first parameter must be the same io.Writer that io
	// declares, or the target package's types wouldn't line up.
	sig, ok := fmtPkg.Scope().Lookup("Fprintf").Type().(*types.Signature)
	if !ok {
		t.Fatal("fmt.Fprintf isn't a function")
	}
	writer := ioPkg.Scope().Lookup("Writer").Type()
	if got := sig.Params().At(0).Type(); !types.Identical(got, writer) {
		t.Errorf("fmt.Fprintf takes %v, not io.Writer from the same import", got)
	}
	if pkg, err := imp.Import("unsafe"); err != nil || pkg != types.Unsafe {
		t.Errorf("Import(unsafe) = %v, %v", pkg, err)
	}
	if imp.firstErr != nil {
		t.Errorf("type error in the standard library: %v", imp.firstErr)
	}
}

func TestSourceImporterVendoredImportMap(t *testing.T) {
	pkgs, _, err := goList(t.Context(), appFixture)
	if err != nil {
		t.Fatal(err)
	}
	// net/http imports golang.org/x/net packages vendored into the
	// standard library, which only resolve through its ImportMap.
	p := pkgs["net/http"]
	if p == nil || len(p.ImportMap) == 0 {
		t.Skip("net/http isn't in the fixture's graph or has no vendored imports")
	}
	imp := newSourceImporter(t.Context(), token.NewFileSet(), pkgs)
	if _, err := imp.Import("net/http"); err != nil {
		t.Fatal(err)
	}
	if imp.firstErr != nil {
		t.Errorf("type error checking net/http from source: %v", imp.firstErr)
	}
}

func TestSourceImporterCycle(t *testing.T) {
	dir := t.TempDir()
	pkgs := map[string]*listedPackage{}
	for _, c := range []struct{ name, imports string }{{"a", "b"}, {"b", "a"}} {
		d := filepath.Join(dir, c.name)
		if err := os.Mkdir(d, 0o700); err != nil {
			t.Fatal(err)
		}
		src := "package " + c.name + "\n\nimport _ \"example.com/" + c.imports + "\"\n"
		if err := os.WriteFile(filepath.Join(d, c.name+".go"), []byte(src), 0o600); err != nil {
			t.Fatal(err)
		}
		path := "example.com/" + c.name
		pkgs[path] = &listedPackage{ImportPath: path, Dir: d, GoFiles: []string{c.name + ".go"}}
	}
	imp := newSourceImporter(t.Context(), token.NewFileSet(), pkgs)
	if _, err := imp.Import("example.com/a"); err != nil {
		t.Fatal(err)
	}
	if imp.firstErr == nil || !strings.Contains(imp.firstErr.Error(), "import cycle") {
		t.Errorf("firstErr = %v, want an import cycle", imp.firstErr)
	}
	if len(imp.checking) != 0 {
		t.Errorf("packages left mid-check: %v", imp.checking)
	}
}

func TestSourceImporterErrors(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "bad.go"), []byte("package bad\n\nfunc {\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	pkgs := map[string]*listedPackage{
		"example.com/bad": {ImportPath: "example.com/bad", Dir: dir, GoFiles: []string{"bad.go"}},
	}
	imp := newSourceImporter(t.Context(), token.NewFileSet(), pkgs)
	_, err := imp.Import("example.com/bad")
	if err == nil || !strings.Contains(err.Error(), "parsing example.com/bad") {
		t.Fatalf("Import(bad) error = %v, want a parse error", err)
	}
	if _, err2 := imp.Import("example.com/bad"); !errors.Is(err2, err) {
		t.Errorf("second Import(bad) error = %v, want cached %v", err2, err)
	}
	if _, err := imp.Import("example.com/unlisted"); err == nil || !strings.Contains(err.Error(), "didn't report it") {
		t.Errorf("Import(unlisted) error = %v", err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	imp = newSourceImporter(ctx, token.NewFileSet(), pkgs)
	if _, err := imp.Import("example.com/bad"); !errors.Is(err, context.Canceled) {
		t.Errorf("Import with canceled context error = %v, want context.Canceled", err)
	}
}

func TestGoListStartError(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing")
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name   string
		dir    string
		noPath bool
	}{
		{"missing dir", missing, false},
		{"dir is a file", file, false},
		{"no go on PATH", t.TempDir(), true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.noPath {
				t.Setenv("PATH", t.TempDir())
			}
			_, err := AnalyzeDir(tt.dir)
			if err == nil {
				t.Fatal("AnalyzeDir succeeded, want an error")
			}
			cause := errors.Unwrap(err)
			if cause == nil {
				t.Fatalf("error %q wraps nothing, want the exec error", err)
			}
			if want := fmt.Sprintf("go list in %s: %v", tt.dir, cause); err.Error() != want {
				t.Errorf("error = %q, want %q", err, want)
			}
		})
	}
}

func TestGoListErrorKeepsStderr(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("not a go.mod\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err := AnalyzeDir(dir)
	if err == nil {
		t.Fatal("AnalyzeDir succeeded, want an error")
	}
	if !strings.Contains(err.Error(), "exit status 1: go: ") || !strings.Contains(err.Error(), "go.mod:1") {
		t.Errorf("error = %q, want go list's stderr after the exit status", err)
	}
}
