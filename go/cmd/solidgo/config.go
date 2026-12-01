package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
)

// ConfigFile is the name solidgo looks for in the working directory when
// no --config flag is given.
const ConfigFile = "solidgo.yaml"

// defaultOut is where capabilities.gen.ts goes, relative to web.dir, when
// codegen.out is not set.
const defaultOut = "src/capabilities.gen.ts"

// Config holds the settings in solidgo.yaml. See docs/SPEC.md, section 7.
type Config struct {
	Go      GoConfig
	Web     WebConfig
	Codegen CodegenConfig
}

// GoConfig is the go: section.
type GoConfig struct {
	// Dir is the Go module root.
	Dir string
	// Pkg is the package to build and run, relative to Dir.
	Pkg string
	// Args are passed to the built binary.
	Args []string
	// Watch lists extra globs, relative to Dir, whose changes count as Go
	// changes. *.go files are always watched.
	Watch []string
}

// WebConfig is the web: section.
type WebConfig struct {
	// Dir is the directory holding vite.config.ts.
	Dir string
	// VitePort is the internal Vite dev server port that Go proxies to.
	VitePort int
}

// CodegenConfig is the codegen: section.
type CodegenConfig struct {
	// Out is the path of the generated TypeScript file. Empty means
	// <web.dir>/src/capabilities.gen.ts.
	Out string
}

// DefaultConfig returns the settings used when there is no solidgo.yaml.
// Its paths are relative; LoadConfig and loadConfigOrDefault make them
// absolute.
func DefaultConfig() Config {
	return Config{
		Go:  GoConfig{Dir: ".", Pkg: "."},
		Web: WebConfig{Dir: ".", VitePort: 5173},
	}
}

// LoadConfig reads the solidgo.yaml at file. Keys it leaves out keep their
// DefaultConfig values. Relative paths in the file are resolved against
// the file's directory, and an empty codegen.out becomes
// <web.dir>/src/capabilities.gen.ts.
func LoadConfig(file string) (Config, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return Config{}, err
	}
	cfg, err := parseConfig(file, data)
	if err != nil {
		return Config{}, err
	}
	abs, err := filepath.Abs(file)
	if err != nil {
		return Config{}, err
	}
	return cfg.resolve(filepath.Dir(abs)), nil
}

// loadConfigOrDefault loads the file named by the --config flag. With no
// flag it loads solidgo.yaml from the working directory if there is one,
// and otherwise returns DefaultConfig resolved against the working
// directory.
func loadConfigOrDefault(flagPath string) (Config, error) {
	if flagPath != "" {
		return LoadConfig(flagPath)
	}
	cfg, err := LoadConfig(ConfigFile)
	if err == nil || !errors.Is(err, fs.ErrNotExist) {
		return cfg, err
	}
	wd, err := os.Getwd()
	if err != nil {
		return Config{}, err
	}
	return DefaultConfig().resolve(wd), nil
}

// resolve makes the paths in c absolute against base. Go.Pkg stays
// relative to Go.Dir; see PkgDir.
func (c Config) resolve(base string) Config {
	c.Go.Dir = absAgainst(base, c.Go.Dir)
	c.Web.Dir = absAgainst(base, c.Web.Dir)
	if c.Codegen.Out == "" {
		c.Codegen.Out = filepath.Join(c.Web.Dir, filepath.FromSlash(defaultOut))
	} else {
		c.Codegen.Out = absAgainst(base, c.Codegen.Out)
	}
	return c
}

// PkgDir is the directory of the Go package: Go.Pkg joined to Go.Dir
// unless Go.Pkg is absolute.
func (c *Config) PkgDir() string {
	return absAgainst(c.Go.Dir, c.Go.Pkg)
}

func absAgainst(base, p string) string {
	p = filepath.FromSlash(p)
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	return filepath.Join(base, p)
}

type fieldKind int

const (
	stringField fieldKind = iota
	listField
	portField
)

type fieldSpec struct {
	key  string
	kind fieldKind
}

// configSchema lists every key solidgo.yaml accepts, by section.
var configSchema = []struct {
	section string
	fields  []fieldSpec
}{
	{"go", []fieldSpec{{"dir", stringField}, {"pkg", stringField}, {"args", listField}, {"watch", listField}}},
	{"web", []fieldSpec{{"dir", stringField}, {"vite_port", portField}}},
	{"codegen", []fieldSpec{{"out", stringField}}},
}

func sectionFields(section string) ([]fieldSpec, bool) {
	for _, s := range configSchema {
		if s.section == section {
			return s.fields, true
		}
	}
	return nil, false
}

// oneOf formats names as `a, b or c`.
func oneOf(names []string) string {
	if len(names) == 1 {
		return names[0]
	}
	return strings.Join(names[:len(names)-1], ", ") + " or " + names[len(names)-1]
}

// configParser reads the small subset of YAML that solidgo.yaml needs:
// top-level sections holding key: value pairs, where a value is a scalar
// (plain, 'single' or "double" quoted), an inline [list] or a block list
// of "- item" lines. Anything else is an error that names the line.
type configParser struct {
	name string
	cfg  Config
	line int

	section       string
	sectionIndent int
	seenSections  map[string]bool
	seenKeys      map[string]bool

	// The list field waiting for "- item" lines, if any.
	list       *[]string
	listIndent int
}

func parseConfig(name string, data []byte) (Config, error) {
	p := &configParser{name: name, cfg: DefaultConfig(), seenSections: map[string]bool{}}
	first := true
	for i, raw := range strings.Split(string(data), "\n") {
		p.line = i + 1
		raw = strings.TrimRight(raw, " \t\r")
		indent := len(raw) - len(strings.TrimLeft(raw, " "))
		if strings.HasPrefix(raw[indent:], "\t") {
			return Config{}, p.errorf("tabs are not allowed in indentation")
		}
		text, err := stripComment(raw[indent:])
		if err != nil {
			return Config{}, p.errorf("%v", err)
		}
		if text == "" {
			continue
		}
		if first && indent == 0 && text == "---" {
			first = false
			continue
		}
		first = false
		if err := p.parseLine(indent, text); err != nil {
			return Config{}, err
		}
	}
	if err := p.endList(); err != nil {
		return Config{}, err
	}
	return p.cfg, nil
}

func (p *configParser) errorf(format string, args ...any) error {
	return fmt.Errorf("%s:%d: %s", p.name, p.line, fmt.Sprintf(format, args...))
}

func (p *configParser) parseLine(indent int, text string) error {
	if p.list != nil && (text == "-" || strings.HasPrefix(text, "- ")) {
		if indent < p.listIndent {
			return p.errorf("list item is indented less than its key")
		}
		item, err := parseScalar(strings.TrimSpace(text[1:]))
		if err != nil {
			return p.errorf("%v", err)
		}
		*p.list = append(*p.list, item)
		return nil
	}
	if err := p.endList(); err != nil {
		return err
	}
	if text == "-" || strings.HasPrefix(text, "- ") {
		return p.errorf("unexpected list item")
	}
	key, value, err := splitKey(text)
	if err != nil {
		return p.errorf("%v", err)
	}
	if indent == 0 {
		return p.startSection(key, value)
	}
	if p.section == "" {
		return p.errorf("unexpected indentation")
	}
	if p.sectionIndent < 0 {
		p.sectionIndent = indent
	} else if indent != p.sectionIndent {
		return p.errorf("inconsistent indentation: want %d spaces, got %d", p.sectionIndent, indent)
	}
	return p.setField(indent, key, value)
}

func (p *configParser) startSection(key, value string) error {
	if _, ok := sectionFields(key); !ok {
		names := make([]string, len(configSchema))
		for i, s := range configSchema {
			names[i] = s.section
		}
		return p.errorf("unknown section %q (want %s)", key, oneOf(names))
	}
	if p.seenSections[key] {
		return p.errorf("duplicate section %q", key)
	}
	if value != "" {
		return p.errorf("section %q must hold indented key: value lines", key)
	}
	p.seenSections[key] = true
	p.section = key
	p.sectionIndent = -1
	p.seenKeys = map[string]bool{}
	return nil
}

func (p *configParser) setField(indent int, key, value string) error {
	fields, _ := sectionFields(p.section)
	spec, ok := fieldSpec{}, false
	names := make([]string, len(fields))
	for i, f := range fields {
		names[i] = f.key
		if f.key == key {
			spec, ok = f, true
		}
	}
	if !ok {
		return p.errorf("unknown key %q in section %q (want %s)", key, p.section, oneOf(names))
	}
	if p.seenKeys[key] {
		return p.errorf("duplicate key %q in section %q", key, p.section)
	}
	p.seenKeys[key] = true
	qualified := p.section + "." + key

	switch spec.kind {
	case listField:
		dst := p.listField(key)
		switch {
		case value == "":
			*dst = []string{}
			p.list = dst
			p.listIndent = indent
		case strings.HasPrefix(value, "["):
			items, err := parseInlineList(value)
			if err != nil {
				return p.errorf("%s: %v", qualified, err)
			}
			*dst = items
		default:
			return p.errorf("%s must be a list, like [\"a\", \"b\"] or \"- a\" lines", qualified)
		}
		if qualified == "go.watch" && p.list == nil {
			return p.checkGlobs(*dst)
		}
	case portField:
		port, err := strconv.Atoi(value)
		if err != nil || port < 1 || port > 65535 {
			return p.errorf("%s must be a port number from 1 to 65535, got %q", qualified, value)
		}
		p.cfg.Web.VitePort = port
	case stringField:
		if value == "" {
			return p.errorf("%s needs a value", qualified)
		}
		s, err := parseScalar(value)
		if err != nil {
			return p.errorf("%s: %v", qualified, err)
		}
		if s == "" {
			return p.errorf("%s must not be empty", qualified)
		}
		*p.stringField(key) = s
	}
	return nil
}

func (p *configParser) listField(key string) *[]string {
	if key == "args" {
		return &p.cfg.Go.Args
	}
	return &p.cfg.Go.Watch
}

func (p *configParser) stringField(key string) *string {
	switch p.section + "." + key {
	case "go.dir":
		return &p.cfg.Go.Dir
	case "go.pkg":
		return &p.cfg.Go.Pkg
	case "web.dir":
		return &p.cfg.Web.Dir
	default:
		return &p.cfg.Codegen.Out
	}
}

// endList finishes the block list in progress, if any.
func (p *configParser) endList() error {
	if p.list == nil {
		return nil
	}
	list := p.list
	p.list = nil
	if list == &p.cfg.Go.Watch {
		return p.checkGlobs(*list)
	}
	return nil
}

func (p *configParser) checkGlobs(globs []string) error {
	for _, g := range globs {
		if err := validateGlob(g); err != nil {
			return p.errorf("go.watch: %v", err)
		}
	}
	return nil
}

// splitKey splits `key: value` into its key and its value, which may be
// empty.
func splitKey(text string) (key, value string, err error) {
	i := strings.Index(text, ":")
	if i < 0 || (i+1 < len(text) && text[i+1] != ' ') {
		return "", "", fmt.Errorf("expected key: value, got %q", text)
	}
	key = text[:i]
	for _, r := range key {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '_' {
			return "", "", fmt.Errorf("invalid key %q", key)
		}
	}
	if key == "" {
		return "", "", fmt.Errorf("missing key before ':'")
	}
	return key, strings.TrimSpace(text[i+1:]), nil
}

// stripComment removes a trailing # comment from s, ignoring # inside
// quotes and # not preceded by a space.
func stripComment(s string) (string, error) {
	var quote byte
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case quote == '"' && c == '\\':
			i++
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
		case c == '#' && (i == 0 || s[i-1] == ' ' || s[i-1] == '\t'):
			return strings.TrimRight(s[:i], " \t"), nil
		}
	}
	if quote != 0 {
		return "", fmt.Errorf("unterminated %c-quoted string", quote)
	}
	return s, nil
}

// parseScalar reads a plain, single-quoted or double-quoted scalar.
func parseScalar(s string) (string, error) {
	switch {
	case s == "":
		return "", fmt.Errorf("missing value")
	case s[0] == '"':
		if len(s) < 2 || s[len(s)-1] != '"' {
			return "", fmt.Errorf("invalid double-quoted string %s", s)
		}
		v, err := strconv.Unquote(s)
		if err != nil {
			return "", fmt.Errorf("invalid double-quoted string %s", s)
		}
		return v, nil
	case s[0] == '\'':
		if len(s) < 2 || s[len(s)-1] != '\'' {
			return "", fmt.Errorf("invalid single-quoted string %s", s)
		}
		inner := s[1 : len(s)-1]
		if strings.Contains(strings.ReplaceAll(inner, "''", ""), "'") {
			return "", fmt.Errorf("invalid single-quoted string %s", s)
		}
		return strings.ReplaceAll(inner, "''", "'"), nil
	case strings.ContainsAny(s[:1], "[]{}&*!|>%@`,"):
		return "", fmt.Errorf("unsupported value %s (quote it to use it as a string)", s)
	case strings.Contains(s, ": ") || strings.HasSuffix(s, ":"):
		return "", fmt.Errorf("nested mappings are not supported: %s", s)
	}
	return s, nil
}

// parseInlineList reads ["a", 'b', c].
func parseInlineList(s string) ([]string, error) {
	if !strings.HasSuffix(s, "]") {
		return nil, fmt.Errorf("unterminated list %s", s)
	}
	inner := strings.TrimSpace(s[1 : len(s)-1])
	items := []string{}
	if inner == "" {
		return items, nil
	}
	var quote byte
	start := 0
	for i := 0; i <= len(inner); i++ {
		if i < len(inner) {
			c := inner[i]
			switch {
			case quote == '"' && c == '\\':
				i++
				continue
			case quote != 0:
				if c == quote {
					quote = 0
				}
				continue
			case c == '"' || c == '\'':
				quote = c
				continue
			case c == '[' || c == ']' || c == '{' || c == '}':
				return nil, fmt.Errorf("nested lists and mappings are not supported")
			case c != ',':
				continue
			}
		}
		item := strings.TrimSpace(inner[start:i])
		if item == "" {
			return nil, fmt.Errorf("empty list item")
		}
		v, err := parseScalar(item)
		if err != nil {
			return nil, err
		}
		items = append(items, v)
		start = i + 1
	}
	return items, nil
}

// validateGlob reports whether g is a usable watch glob: slash-separated,
// relative, and made of path.Match patterns or "**".
func validateGlob(g string) error {
	if g == "" {
		return fmt.Errorf("empty glob")
	}
	if path.IsAbs(g) || filepath.IsAbs(g) {
		return fmt.Errorf("glob %q must be relative to go.dir", g)
	}
	for _, seg := range strings.Split(cleanGlob(g), "/") {
		if _, err := path.Match(seg, ""); err != nil {
			return fmt.Errorf("invalid glob %q: %w", g, err)
		}
	}
	return nil
}

func cleanGlob(g string) string {
	return strings.TrimPrefix(path.Clean(filepath.ToSlash(g)), "./")
}

// matchGlob matches a slash-separated relative path against a glob in
// which "**" stands for any number of directories, including none.
func matchGlob(glob, name string) bool {
	return matchSegments(strings.Split(cleanGlob(glob), "/"), strings.Split(name, "/"))
}

func matchSegments(glob, name []string) bool {
	for len(glob) > 0 {
		if glob[0] == "**" {
			for i := 0; i <= len(name); i++ {
				if matchSegments(glob[1:], name[i:]) {
					return true
				}
			}
			return false
		}
		if len(name) == 0 {
			return false
		}
		if ok, _ := path.Match(glob[0], name[0]); !ok {
			return false
		}
		glob, name = glob[1:], name[1:]
	}
	return len(name) == 0
}
