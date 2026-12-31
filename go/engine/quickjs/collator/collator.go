// Package collator is a [quickjs.Collator] built on golang.org/x/text/collate.
// It gives a server bundle Intl.Collator and a locale-aware localeCompare,
// with the collation tables in the Go binary instead of the QuickJS heap:
//
//	quickjs.Factory(quickjs.Config{}, quickjs.WithCollator(collator.New()))
//
// The tables come from CLDR 23, older than the ones in browsers. They don't
// reorder scripts, so Latin sorts before Cyrillic in Russian, where browsers
// put Cyrillic first.
package collator

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"
	"unicode"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
	"golang.org/x/text/unicode/norm"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
)

// defaultLocale is used when no requested locale is supported. Its order is
// CLDR's root order.
const defaultLocale = "en"

// rootLanguages sort in CLDR's root order, so x/text has no table for them.
var rootLanguages = []string{"ga", "id", "it", "lb", "ms", "nl", "no", "pt", "sw", "xh", "zu"}

// collations are the variants x/text has a table for, or uses by default.
var collations = map[string][]string{
	"de":      {"phonebk"},
	"ln":      {"phonetic"},
	"zh":      {"pinyin", "stroke"},
	"zh-Hant": {"pinyin", "stroke"},
}

// sameOrder names another locale with the same order, for locales whose own
// table x/text never finds: it looks nb up as no, and bs and sr-Latn as sh.
var sameOrder = map[string]string{
	"nb":      "nn",
	"no":      "nn",
	"bs":      "hr",
	"bs-Cyrl": "sr",
	"sr-Latn": "hr",
}

// supported holds the locales with their own table and rootLanguages.
var supported = sync.OnceValue(func() map[string]bool {
	m := make(map[string]bool)
	for _, l := range rootLanguages {
		m[l] = true
	}
	for _, t := range collate.Supported() {
		b, s, r := t.Raw()
		if t, err := language.Raw.Compose(b, s, r); err == nil && t != language.Und {
			m[t.String()] = true
		}
	}
	delete(m, "en-US") // Same order as en.
	return m
})

// Collator implements [quickjs.Collator]. It is safe for concurrent use.
type Collator struct {
	// comparers maps resolved options to a *sync.Pool of *comparer. Only
	// options ResolvedOptions can return are kept, which bounds it.
	comparers sync.Map
}

var _ quickjs.Collator = (*Collator)(nil)

// New returns a Collator.
func New() *Collator { return &Collator{} }

// Compare implements [quickjs.Collator].
func (c *Collator) Compare(locales []string, opts quickjs.CollatorOptions, a, b string) (int, error) {
	// JS passes options that are already resolved, so try them as they are.
	if len(locales) == 1 && opts.Numeric != nil && opts.IgnorePunctuation != nil {
		key := quickjs.ResolvedCollatorOptions{
			Locale:            locales[0],
			Usage:             opts.Usage,
			Sensitivity:       opts.Sensitivity,
			IgnorePunctuation: *opts.IgnorePunctuation,
			Collation:         opts.Collation,
			Numeric:           *opts.Numeric,
			CaseFirst:         opts.CaseFirst,
		}
		if p, ok := c.comparers.Load(key); ok {
			return compareWith(p, a, b)
		}
	}
	r, err := c.ResolvedOptions(locales, opts)
	if err != nil {
		return 0, err
	}
	p, ok := c.comparers.Load(r)
	if !ok {
		p, _ = c.comparers.LoadOrStore(r, &sync.Pool{New: func() any { return newComparer(r) }})
	}
	return compareWith(p, a, b)
}

func compareWith(pool any, a, b string) (int, error) {
	p, ok := pool.(*sync.Pool)
	if !ok {
		return 0, fmt.Errorf("collator: unexpected pool %T", pool)
	}
	cp, ok := p.Get().(*comparer)
	if !ok {
		return 0, errors.New("collator: unexpected value in pool")
	}
	defer p.Put(cp)
	return cp.compare(a, b), nil
}

// ResolvedOptions implements [quickjs.Collator].
func (c *Collator) ResolvedOptions(locales []string, opts quickjs.CollatorOptions) (quickjs.ResolvedCollatorOptions, error) {
	tags, err := parseAll(locales)
	if err != nil {
		return quickjs.ResolvedCollatorOptions{}, err
	}
	locale, tag := defaultLocale, language.Und
	for _, t := range tags {
		if l, ok := match(t); ok {
			locale, tag = l, t
			break
		}
	}

	// An extension in the tag, such as -u-kn, sets an option the caller
	// didn't. It stays in the resolved locale unless the caller overrode it.
	extension := ""
	pick := func(key, option, def string, valid func(string) bool) string {
		value := def
		ext := tag.TypeForKey(key)
		if key != "co" && ext == "" && hasKey(tag, key) {
			ext = "true"
		}
		if ext != "" && valid(ext) {
			value = ext
		} else {
			ext = ""
		}
		if option != "" && valid(option) {
			value = option
		}
		if ext != "" && ext == value {
			extension += "-" + key
			if ext != "true" {
				extension += "-" + ext
			}
		}
		return value
	}
	oneOf := func(values ...string) func(string) bool {
		return func(s string) bool { return slices.Contains(values, s) }
	}
	numeric := ""
	if opts.Numeric != nil {
		numeric = fmt.Sprint(*opts.Numeric)
	}
	caseFirst := "false"
	if locale == "da" || locale == "mt" {
		caseFirst = "upper"
	}
	r := quickjs.ResolvedCollatorOptions{
		Usage:             cmp.Or(opts.Usage, "sort"),
		Sensitivity:       cmp.Or(opts.Sensitivity, "variant"),
		IgnorePunctuation: locale == "th",
		// These three add to extension, in alphabetical order.
		Collation: pick("co", strings.ToLower(opts.Collation), "default", oneOf(collations[locale]...)),
		CaseFirst: pick("kf", opts.CaseFirst, caseFirst, oneOf("upper", "lower", "false")),
		Numeric:   pick("kn", numeric, "false", oneOf("true", "false")) == "true",
	}
	if opts.IgnorePunctuation != nil {
		r.IgnorePunctuation = *opts.IgnorePunctuation
	}
	r.Locale = locale
	if extension != "" {
		r.Locale += "-u" + extension
	}
	return r, nil
}

// SupportedLocalesOf implements [quickjs.Collator].
func (c *Collator) SupportedLocalesOf(locales []string) ([]string, error) {
	tags, err := parseAll(locales)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, t := range tags {
		if _, ok := match(t); ok && !slices.Contains(out, t.String()) {
			out = append(out, t.String())
		}
	}
	return out, nil
}

// localeID is UTS #35's unicode_locale_id. language.Parse also takes
// underscores, "root" and private use tags, which JS rejects.
var localeID = regexp.MustCompile(`(?i)^(?:[a-z]{2,3}|[a-z]{5,8})(?:-[a-z]{4})?(?:-(?:[a-z]{2}|[0-9]{3}))?` +
	`(?:-(?:[a-z0-9]{5,8}|[0-9][a-z0-9]{3}))*(?:-[0-9a-wy-z](?:-[a-z0-9]{2,8})+)*(?:-x(?:-[a-z0-9]{1,8})+)?$`)

func parseAll(locales []string) ([]language.Tag, error) {
	tags := make([]language.Tag, len(locales))
	for i, l := range locales {
		t, err := language.Deprecated.Parse(l)
		// A ValueError is a well-formed tag with an unknown part, which is
		// only unsupported.
		var unknown language.ValueError
		if !localeID.MatchString(l) || (err != nil && !errors.As(err, &unknown)) {
			return nil, fmt.Errorf("%w: %q", quickjs.ErrInvalidLocale, l)
		}
		tags[i] = t
	}
	return tags, nil
}

// match returns the supported locale for t. Regions fall away unless they
// change the order, by themselves (fr-CA) or through their script (zh-TW).
func match(t language.Tag) (string, bool) {
	base, _, region := t.Raw()
	script, _ := t.Script()
	for _, l := range []string{base.String() + "-" + region.String(), base.String() + "-" + script.String(), base.String()} {
		if supported()[l] {
			return l, true
		}
	}
	return "", false
}

func hasKey(t language.Tag, key string) bool {
	u, ok := t.Extension('u')
	return ok && slices.Contains(u.Tokens(), key)
}

// comparer compares strings with one set of options. collate.Collator has
// scratch space, so only one goroutine may use a comparer at a time.
type comparer struct {
	ignorePunctuation bool
	steps             []func(a, b string) int
}

func newComparer(r quickjs.ResolvedCollatorOptions) *comparer {
	locale, _, _ := strings.Cut(r.Locale, "-u-")
	tag := language.Raw.Make(cmp.Or(sameOrder[locale], locale))
	set := func(key, value string) {
		if t, err := tag.SetTypeForKey(key, value); err == nil {
			tag = t
		}
	}
	if locale == "fr-CA" {
		set("kb", "true") // Canadian French compares accents from the end.
	}
	if r.Collation != "default" {
		set("co", r.Collation)
	}
	if r.Numeric {
		set("kn", "true")
	}
	by := func(opts ...collate.Option) func(a, b string) int {
		return collate.New(tag, opts...).CompareString
	}
	byCase := compareCase
	if r.CaseFirst == "upper" {
		byCase = func(a, b string) int { return compareCase(b, a) }
	}

	c := &comparer{ignorePunctuation: r.IgnorePunctuation}
	switch {
	case r.Sensitivity == "base":
		c.steps = append(c.steps, by(collate.Loose))
	case r.Sensitivity == "accent":
		c.steps = append(c.steps, by(collate.IgnoreCase))
	case r.Sensitivity == "case":
		c.steps = append(c.steps, by(collate.Loose), byCase)
	case r.CaseFirst != "false":
		c.steps = append(c.steps, by(collate.IgnoreCase), byCase, by())
	default:
		c.steps = append(c.steps, by())
	}
	return c
}

func (c *comparer) compare(a, b string) int {
	// x/text has an option for this, but CompareString ignores letters too
	// when it is on, and collation keys ignore the digits of numeric.
	if c.ignorePunctuation {
		a, b = strings.Map(dropPunctuation, a), strings.Map(dropPunctuation, b)
	}
	for _, step := range c.steps {
		if n := step(a, b); n != 0 {
			return n
		}
	}
	return 0
}

func dropPunctuation(r rune) rune {
	if unicode.IsPunct(r) || unicode.IsSpace(r) {
		return -1
	}
	return r
}

// ligatures spells out letters that sort as two, so that compareCase lines
// up "ß" with "ss".
var ligatures = strings.NewReplacer("ß", "ss", "ẞ", "SS", "æ", "ae", "Æ", "AE", "œ", "oe", "Œ", "OE")

// compareCase orders two strings with the same letters by the case of those
// letters, lowercase first. x/text can't ignore accents without also ignoring
// case, and has no caseFirst.
func compareCase(a, b string) int {
	return slices.Compare(letterCases(a), letterCases(b))
}

func letterCases(s string) []byte {
	var out []byte
	for _, r := range norm.NFKD.String(ligatures.Replace(s)) {
		switch {
		case unicode.IsUpper(r):
			out = append(out, 1)
		case unicode.IsLetter(r):
			out = append(out, 0)
		}
	}
	return out
}
