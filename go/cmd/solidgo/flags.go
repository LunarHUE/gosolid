package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// configOverrides holds the flags that replace solidgo.yaml settings.
// Empty fields leave the setting alone. Paths are relative to the working
// directory.
type configOverrides struct {
	config string
	dir    string
	pkg    string
	webDir string
	out    string // codegen.out
}

// register adds the flags to fset. withOut adds --out for codegen.out;
// solidgo build uses --out for the binary instead.
func (o *configOverrides) register(fset *flag.FlagSet, withOut bool) {
	fset.StringVar(&o.config, "config", "", "path to solidgo.yaml (default: ./"+ConfigFile+" if it exists)")
	fset.StringVar(&o.dir, "dir", "", "Go module directory (overrides go.dir)")
	fset.StringVar(&o.pkg, "pkg", "", "Go package directory, relative to the module directory (overrides go.pkg)")
	fset.StringVar(&o.webDir, "web-dir", "", "directory holding vite.config.ts (overrides web.dir)")
	if withOut {
		fset.StringVar(&o.out, "out", "", "output .ts file (overrides codegen.out)")
	}
}

// load reads solidgo.yaml and applies the overrides. When the command
// should stop it prints the error and returns an exit code of 0 or more;
// otherwise the code is -1.
func (o *configOverrides) load(cmd string, stderr io.Writer) (Config, int) {
	cfg, err := o.apply()
	if err != nil {
		_, _ = fmt.Fprintf(stderr, "%s: %v\n", cmd, err)
		return Config{}, 1
	}
	if strings.Contains(cfg.Go.Pkg, "...") {
		_, _ = fmt.Fprintf(stderr, "%s: package %q must be one directory, not a pattern\n", cmd, cfg.Go.Pkg)
		return Config{}, 2
	}
	return cfg, -1
}

func (o *configOverrides) apply() (Config, error) {
	cfg, err := loadConfigOrDefault(o.config)
	if err != nil {
		return Config{}, err
	}
	wd, err := os.Getwd()
	if err != nil {
		return Config{}, err
	}
	if o.dir != "" {
		cfg.Go.Dir = absAgainst(wd, o.dir)
	}
	if o.pkg != "" {
		cfg.Go.Pkg = o.pkg
	}
	if o.webDir != "" {
		// A codegen.out that came from the default follows web.dir.
		followsWeb := cfg.Codegen.Out == filepath.Join(cfg.Web.Dir, filepath.FromSlash(defaultOut))
		cfg.Web.Dir = absAgainst(wd, o.webDir)
		if followsWeb {
			cfg.Codegen.Out = filepath.Join(cfg.Web.Dir, filepath.FromSlash(defaultOut))
		}
	}
	if o.out != "" {
		cfg.Codegen.Out = absAgainst(wd, o.out)
	}
	return cfg, nil
}

// parseFlags parses args into fset. It returns 0 for -h, 2 for a bad
// flag and -1 when the command should go on.
func parseFlags(fset *flag.FlagSet, args []string) int {
	if err := fset.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	return -1
}

// goBuildTarget is the package argument for go build, run in cfg.Go.Dir.
func goBuildTarget(cfg *Config) string {
	pkgDir := cfg.PkgDir()
	rel, err := filepath.Rel(cfg.Go.Dir, pkgDir)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return pkgDir
	}
	if rel == "." {
		return "."
	}
	return "./" + filepath.ToSlash(rel)
}
