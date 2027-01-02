package codegen

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// AnalyzeDir builds a [Schema] from the Go package in dir without running
// it. See [AnalyzeFiles] for what it looks for. It needs the go command:
// it runs go list to compile the package's dependencies, then
// type-checks the package against their export data. If that export data
// is in a format this binary can't read, which happens when the go command
// is newer than the Go gosolid was built with, it type-checks the
// dependencies from source instead.
func AnalyzeDir(dir string) (Schema, error) {
	return AnalyzeDirContext(context.Background(), dir)
}

// AnalyzeDirContext is [AnalyzeDir] with a context that bounds the go
// list run.
func AnalyzeDirContext(ctx context.Context, dir string) (Schema, error) {
	pkgs, target, err := listPackages(ctx, dir)
	if err != nil {
		return Schema{}, err
	}
	fset := token.NewFileSet()
	files, err := parseFiles(fset, target.Dir, append(target.GoFiles, target.CgoFiles...))
	if err != nil {
		return Schema{}, err
	}
	export := newExportImporter(fset, pkgs)
	info, err := typeCheck(fset, target, files, export)
	if err != nil && export.err != nil {
		// Start over rather than mixing in source-checked packages: a
		// package from export data and the same package checked from
		// source are different *types.Package values, and their types
		// wouldn't be identical.
		src := newSourceImporter(ctx, fset, pkgs)
		info, err = typeCheck(fset, target, files, src)
		if err != nil {
			return Schema{}, toolchainError(ctx, dir, export.err, src.firstErr, err)
		}
	}
	if err != nil {
		return Schema{}, err
	}
	source := func(pkgPath string) []*ast.File {
		p := pkgs[pkgPath]
		if p == nil || p.Standard {
			return nil
		}
		files, err := parseFiles(fset, p.Dir, append(p.GoFiles, p.CgoFiles...))
		if err != nil {
			return nil // docs are best effort
		}
		return files
	}
	return analyze(fset, files, info, source)
}

// typeCheck checks the target package's files, importing its dependencies
// with imp.
func typeCheck(fset *token.FileSet, target *listedPackage, files []*ast.File, imp types.Importer) (*types.Info, error) {
	conf := types.Config{
		Importer:    importMapper{imp, target.ImportMap},
		FakeImportC: len(target.CgoFiles) > 0,
	}
	info := &types.Info{
		Types:      map[ast.Expr]types.TypeAndValue{},
		Uses:       map[*ast.Ident]types.Object{},
		Defs:       map[*ast.Ident]types.Object{},
		Selections: map[*ast.SelectorExpr]*types.Selection{},
	}
	if _, err := conf.Check(target.ImportPath, fset, files, info); err != nil {
		return nil, err
	}
	return info, nil
}

// toolchainError explains a failed type-check after the go command's export
// data couldn't be read and the source fallback failed too. That usually
// means the go command on PATH is newer than the Go gosolid was built with,
// so it names both versions.
func toolchainError(ctx context.Context, dir string, exportErr, depErr, err error) error {
	built, onPath := runtime.Version(), goVersion(ctx, dir)
	if depErr != nil {
		err = fmt.Errorf("%w (first error in a dependency: %w)", err, depErr)
	}
	return fmt.Errorf("gosolid was built with %s, but the go command on PATH is %s and wrote export data gosolid can't read (%w); "+
		"type-checking from source failed too: %w; rebuild gosolid with %s or put %s first on PATH",
		built, onPath, exportErr, err, onPath, built)
}

// goVersion reports the version of the go command that runs in dir, which
// a go.mod toolchain line can make differ from the go on PATH.
func goVersion(ctx context.Context, dir string) string {
	cmd := exec.CommandContext(ctx, "go", "env", "GOVERSION")
	cmd.Dir = dir
	out, err := cmd.Output()
	if v := strings.TrimSpace(string(out)); err == nil && v != "" {
		return v
	}
	return "unknown version"
}

// listPackages runs go list. Tests replace it.
var listPackages = goList

// listedPackage is the part of go list -json output the analyzer uses.
type listedPackage struct {
	ImportPath string
	Dir        string
	Export     string
	GoFiles    []string
	CgoFiles   []string
	ImportMap  map[string]string
	Standard   bool
	DepOnly    bool
	Error      *struct{ Err string }
}

// goList lists the package in dir and its dependencies, building export
// data for each, and returns them by import path along with the package
// itself.
func goList(ctx context.Context, dir string) (map[string]*listedPackage, *listedPackage, error) {
	cmd := exec.CommandContext(ctx, "go", "list", "-e", "-export", "-deps",
		"-json=ImportPath,Dir,Export,GoFiles,CgoFiles,ImportMap,Standard,DepOnly,Error", ".")
	cmd.Dir = dir
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		err = fmt.Errorf("go list in %s: %w", dir, err)
		// stderr is empty when go list couldn't start.
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			err = fmt.Errorf("%w: %s", err, msg)
		}
		return nil, nil, err
	}
	pkgs := map[string]*listedPackage{}
	var target *listedPackage
	var errs []error
	dec := json.NewDecoder(bytes.NewReader(out))
	for dec.More() {
		p := new(listedPackage)
		if err := dec.Decode(p); err != nil {
			return nil, nil, fmt.Errorf("go list in %s: %w", dir, err)
		}
		if p.Error != nil {
			errs = append(errs, fmt.Errorf("%s: %s", p.ImportPath, p.Error.Err))
		}
		pkgs[p.ImportPath] = p
		if !p.DepOnly {
			target = p
		}
	}
	if len(errs) > 0 {
		return nil, nil, errors.Join(errs...)
	}
	if target == nil {
		return nil, nil, fmt.Errorf("go list in %s: no package", dir)
	}
	return pkgs, target, nil
}

func parseFiles(fset *token.FileSet, dir string, names []string) ([]*ast.File, error) {
	files := make([]*ast.File, 0, len(names))
	for _, name := range names {
		f, err := parser.ParseFile(fset, filepath.Join(dir, name), nil, parser.ParseComments|parser.SkipObjectResolution)
		if err != nil {
			return nil, err
		}
		files = append(files, f)
	}
	return files, nil
}

// importMapper resolves vendored import paths before importing.
type importMapper struct {
	imp       types.Importer
	importMap map[string]string
}

func (m importMapper) Import(path string) (*types.Package, error) {
	if p, ok := m.importMap[path]; ok {
		path = p
	}
	return m.imp.Import(path)
}
