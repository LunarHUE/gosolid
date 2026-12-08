package codegen

import (
	"context"
	"fmt"
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"io"
	"os"
	"path/filepath"
)

// exportImporter imports packages from the export data go list -export
// wrote. It's the fast path, but the decoder for that data is compiled into
// this binary: a go command on PATH that's newer than the Go gosolid was
// built with can write a format the decoder doesn't know, and the decoder
// panics on it. exportImporter turns that panic into an error and remembers
// it in err so the caller can redo the check with a [sourceImporter].
type exportImporter struct {
	gc types.Importer
	// err is the first failure to import from export data. Once it's set,
	// every Import fails with it.
	err error
}

func newExportImporter(fset *token.FileSet, pkgs map[string]*listedPackage) *exportImporter {
	return &exportImporter{
		gc: importer.ForCompiler(fset, "gc", func(path string) (io.ReadCloser, error) {
			p := pkgs[path]
			if p == nil || p.Export == "" {
				return nil, fmt.Errorf("no export data for %q", path)
			}
			return os.Open(p.Export)
		}),
	}
}

func (e *exportImporter) Import(path string) (pkg *types.Package, err error) {
	if e.err != nil {
		return nil, e.err
	}
	defer func() {
		if r := recover(); r != nil {
			pkg = nil
			if rerr, ok := r.(error); ok {
				err = fmt.Errorf("reading export data for %q: %w", path, rerr)
			} else {
				err = fmt.Errorf("reading export data for %q: %v", path, r)
			}
		}
		if err != nil {
			e.err = err
		}
	}()
	return e.gc.Import(path)
}

// sourceImporter imports packages by parsing and type-checking their
// source, using the files and import maps go list reported for the go
// command's build context. It's slower than export data but works whatever
// format the go command on PATH writes.
//
// Packages are checked once and cached, so every package in the graph sees
// the same *types.Package for each of its imports. Function bodies are
// skipped, and type errors in dependencies are recorded in firstErr rather
// than failing the import: the go command compiled those packages, so an
// error there comes from what go/types can't model (cgo, mostly) or from a
// Go version this binary doesn't know, and only matters if the package being
// analyzed then fails to check.
type sourceImporter struct {
	ctx      context.Context // bounds this one type-check run
	fset     *token.FileSet
	pkgs     map[string]*listedPackage
	done     map[string]*types.Package
	failed   map[string]error
	checking map[string]bool
	// firstErr is the first type error found in a dependency.
	firstErr error
}

func newSourceImporter(ctx context.Context, fset *token.FileSet, pkgs map[string]*listedPackage) *sourceImporter {
	return &sourceImporter{
		ctx:      ctx,
		fset:     fset,
		pkgs:     pkgs,
		done:     map[string]*types.Package{},
		failed:   map[string]error{},
		checking: map[string]bool{},
	}
}

func (s *sourceImporter) Import(path string) (*types.Package, error) {
	if path == "unsafe" {
		return types.Unsafe, nil
	}
	if pkg := s.done[path]; pkg != nil {
		return pkg, nil
	}
	if err := s.failed[path]; err != nil {
		return nil, err
	}
	if s.checking[path] {
		return nil, fmt.Errorf("import cycle through %q", path)
	}
	if err := s.ctx.Err(); err != nil {
		return nil, err
	}
	p := s.pkgs[path]
	if p == nil {
		return nil, fmt.Errorf("no source for %q: go list didn't report it", path)
	}
	s.checking[path] = true
	pkg, err := s.check(p)
	delete(s.checking, path)
	if err != nil {
		s.failed[path] = err
		return nil, err
	}
	s.done[path] = pkg
	return pkg, nil
}

func (s *sourceImporter) check(p *listedPackage) (*types.Package, error) {
	names := append(append([]string(nil), p.GoFiles...), p.CgoFiles...)
	files := make([]*ast.File, 0, len(names))
	for _, name := range names {
		f, err := parser.ParseFile(s.fset, filepath.Join(p.Dir, name), nil, parser.SkipObjectResolution)
		if err != nil {
			return nil, fmt.Errorf("parsing %s: %w", p.ImportPath, err)
		}
		files = append(files, f)
	}
	conf := types.Config{
		Importer:         importMapper{s, p.ImportMap},
		FakeImportC:      true,
		IgnoreFuncBodies: true,
		Error: func(err error) {
			if s.firstErr == nil {
				s.firstErr = fmt.Errorf("%s: %w", p.ImportPath, err)
			}
		},
	}
	// Errors went to conf.Error above. Check returns a package even when
	// there are some, and it's as complete as go/types could make it.
	pkg, _ := conf.Check(p.ImportPath, s.fset, files, nil)
	return pkg, nil
}
