package codegen

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// AnalyzeDir builds a [Schema] from the Go package in dir without running
// it. See [AnalyzeFiles] for what it looks for. It needs the go command:
// it runs go list to compile the package's dependencies, then
// type-checks the package against their export data.
func AnalyzeDir(dir string) (Schema, error) {
	return AnalyzeDirContext(context.Background(), dir)
}

// AnalyzeDirContext is [AnalyzeDir] with a context that bounds the go
// list run.
func AnalyzeDirContext(ctx context.Context, dir string) (Schema, error) {
	pkgs, target, err := goList(ctx, dir)
	if err != nil {
		return Schema{}, err
	}
	fset := token.NewFileSet()
	files, err := parseFiles(fset, target.Dir, append(target.GoFiles, target.CgoFiles...))
	if err != nil {
		return Schema{}, err
	}
	gc := importer.ForCompiler(fset, "gc", func(path string) (io.ReadCloser, error) {
		p := pkgs[path]
		if p == nil || p.Export == "" {
			return nil, fmt.Errorf("no export data for %q", path)
		}
		return os.Open(p.Export)
	})
	conf := types.Config{
		Importer:    importMapper{gc, target.ImportMap},
		FakeImportC: len(target.CgoFiles) > 0,
	}
	info := &types.Info{
		Types:      map[ast.Expr]types.TypeAndValue{},
		Uses:       map[*ast.Ident]types.Object{},
		Selections: map[*ast.SelectorExpr]*types.Selection{},
	}
	if _, err := conf.Check(target.ImportPath, fset, files, info); err != nil {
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
		return nil, nil, fmt.Errorf("go list in %s: %w: %s", dir, err, strings.TrimSpace(stderr.String()))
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
