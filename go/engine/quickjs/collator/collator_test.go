//go:build cgo

package collator_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/engine/quickjs/collator"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func ptr[T any](v T) *T { return &v }

func TestCompareOrder(t *testing.T) {
	names := []string{"Zoe", "zebra", "Öl", "Ofen", "Apple", "apple", "Äpfel"}
	items := []string{"item10", "Item2", "item2", "item1"}
	for _, tt := range []struct {
		name   string
		locale string
		opts   quickjs.CollatorOptions
		in     []string
		want   string
	}{
		{"de", "de", quickjs.CollatorOptions{}, names, "Äpfel apple Apple Ofen Öl zebra Zoe"},
		{"en", "en", quickjs.CollatorOptions{}, names, "Äpfel apple Apple Ofen Öl zebra Zoe"},
		{"unsupported locale", "xx", quickjs.CollatorOptions{}, names, "Äpfel apple Apple Ofen Öl zebra Zoe"},
		{"sv", "sv", quickjs.CollatorOptions{}, names, "apple Apple Ofen zebra Zoe Äpfel Öl"},
		{"caseFirst upper", "en", quickjs.CollatorOptions{CaseFirst: "upper"}, names, "Äpfel Apple apple Ofen Öl zebra Zoe"},
		{"caseFirst keyword", "en-u-kf-upper", quickjs.CollatorOptions{}, names, "Äpfel Apple apple Ofen Öl zebra Zoe"},
		{"da puts uppercase first", "da", quickjs.CollatorOptions{}, []string{"a", "A", "å", "z"}, "A a z å"},
		{"nb", "nb", quickjs.CollatorOptions{}, []string{"å", "ø", "æ", "z", "a"}, "a z æ ø å"},
		{"sr-Latn", "sr-ME", quickjs.CollatorOptions{}, []string{"d", "ć", "č", "cz"}, "cz č ć d"},
		{"fr", "fr", quickjs.CollatorOptions{}, []string{"côté", "coté", "côte", "cote"}, "cote coté côte côté"},
		{"fr-CA", "fr-CA", quickjs.CollatorOptions{}, []string{"côté", "coté", "côte", "cote"}, "cote côte coté côté"},
		{"zh pinyin", "zh", quickjs.CollatorOptions{}, []string{"中", "一", "阿"}, "阿 一 中"},
		{"zh-TW strokes", "zh-TW", quickjs.CollatorOptions{}, []string{"中", "阿", "一"}, "一 中 阿"},
		{"phonebook", "de-u-co-phonebk", quickjs.CollatorOptions{}, []string{"Af", "Ad", "Ä"}, "Ad Ä Af"},
		{"phonebook option", "de", quickjs.CollatorOptions{Collation: "phonebk"}, []string{"Af", "Ad", "Ä"}, "Ad Ä Af"},
		{"not numeric", "en", quickjs.CollatorOptions{}, items, "item1 item10 item2 Item2"},
		{"numeric", "en", quickjs.CollatorOptions{Numeric: ptr(true)}, items, "item1 item2 Item2 item10"},
		{"numeric keyword", "de-u-kn", quickjs.CollatorOptions{}, items, "item1 item2 Item2 item10"},
		{"option beats keyword", "de-u-kn", quickjs.CollatorOptions{Numeric: ptr(false)}, items, "item1 item10 item2 Item2"},
		{"numeric without punctuation", "en", quickjs.CollatorOptions{Numeric: ptr(true), IgnorePunctuation: ptr(true)},
			[]string{"item 10", "item-9", "item2"}, "item2 item-9 item 10"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			c := collator.New()
			got := slices.Clone(tt.in)
			slices.SortStableFunc(got, func(a, b string) int {
				n, err := c.Compare([]string{tt.locale}, tt.opts, a, b)
				if err != nil {
					t.Fatal(err)
				}
				return n
			})
			if s := strings.Join(got, " "); s != tt.want {
				t.Errorf("got %s, want %s", s, tt.want)
			}
		})
	}
}

func TestSensitivity(t *testing.T) {
	c := collator.New()
	for _, tt := range []struct {
		sensitivity string
		a, b        string
		want        int
	}{
		{"base", "a", "á", 0},
		{"base", "a", "A", 0},
		{"base", "a", "b", -1},
		{"accent", "a", "á", -1},
		{"accent", "a", "A", 0},
		{"case", "a", "á", 0},
		{"case", "a", "A", -1},
		{"case", "Á", "a", 1},
		{"case", "ssA", "ßa", 1},
		{"variant", "a", "á", -1},
		{"variant", "a", "A", -1},
		{"variant", "\u00e4", "a\u0308", 0},
	} {
		got, err := c.Compare([]string{"en"}, quickjs.CollatorOptions{Sensitivity: tt.sensitivity}, tt.a, tt.b)
		if err != nil || got != tt.want {
			t.Errorf("%s: Compare(%q, %q) = %d, %v, want %d", tt.sensitivity, tt.a, tt.b, got, err, tt.want)
		}
	}
	for _, ignore := range []bool{false, true} {
		got, err := c.Compare([]string{"en"}, quickjs.CollatorOptions{IgnorePunctuation: &ignore}, "a-b c", "abc")
		if err != nil || (got == 0) != ignore {
			t.Errorf("ignorePunctuation %t: got %d, %v", ignore, got, err)
		}
	}
}

func TestResolvedOptions(t *testing.T) {
	base := quickjs.ResolvedCollatorOptions{
		Locale: "en", Usage: "sort", Sensitivity: "variant", Collation: "default", CaseFirst: "false",
	}
	for _, tt := range []struct {
		locales []string
		opts    quickjs.CollatorOptions
		change  func(*quickjs.ResolvedCollatorOptions)
	}{
		{nil, quickjs.CollatorOptions{}, func(*quickjs.ResolvedCollatorOptions) {}},
		{[]string{"xx", "de-AT"}, quickjs.CollatorOptions{}, func(r *quickjs.ResolvedCollatorOptions) { r.Locale = "de" }},
		{[]string{"zh-TW"}, quickjs.CollatorOptions{}, func(r *quickjs.ResolvedCollatorOptions) { r.Locale = "zh-Hant" }},
		{[]string{"da"}, quickjs.CollatorOptions{}, func(r *quickjs.ResolvedCollatorOptions) { r.Locale, r.CaseFirst = "da", "upper" }},
		{[]string{"th"}, quickjs.CollatorOptions{}, func(r *quickjs.ResolvedCollatorOptions) { r.Locale, r.IgnorePunctuation = "th", true }},
		{
			[]string{"de-u-co-phonebk-kf-upper-kn-ks-level1"}, quickjs.CollatorOptions{},
			func(r *quickjs.ResolvedCollatorOptions) {
				r.Locale, r.Collation, r.CaseFirst, r.Numeric = "de-u-co-phonebk-kf-upper-kn", "phonebk", "upper", true
			},
		},
		{
			[]string{"de-u-co-trad-kn"}, quickjs.CollatorOptions{Usage: "search", Numeric: ptr(false), Sensitivity: "base"},
			func(r *quickjs.ResolvedCollatorOptions) { r.Locale, r.Usage, r.Sensitivity = "de", "search", "base" },
		},
	} {
		want := base
		tt.change(&want)
		got, err := collator.New().ResolvedOptions(tt.locales, tt.opts)
		if err != nil || got != want {
			t.Errorf("%q: got %+v, %v, want %+v", tt.locales, got, err, want)
		}
	}
}

func TestLocales(t *testing.T) {
	c := collator.New()
	got, err := c.SupportedLocalesOf([]string{"DE-at", "xx", "iw", "de-AT", "en-u-kn", "tlh"})
	if want := []string{"de-AT", "he", "en-u-kn"}; err != nil || !slices.Equal(got, want) {
		t.Errorf("SupportedLocalesOf = %q, %v, want %q", got, err, want)
	}
	for _, bad := range []string{"", "en_US", "e", "root", "x-foo", "i-klingon", "en-u"} {
		if _, err := c.SupportedLocalesOf([]string{bad}); !errors.Is(err, quickjs.ErrInvalidLocale) {
			t.Errorf("SupportedLocalesOf(%q): %v, want ErrInvalidLocale", bad, err)
		}
		if _, err := c.Compare([]string{bad}, quickjs.CollatorOptions{}, "a", "b"); !errors.Is(err, quickjs.ErrInvalidLocale) {
			t.Errorf("Compare(%q): %v, want ErrInvalidLocale", bad, err)
		}
	}
}

func TestConcurrentCompare(t *testing.T) {
	c := collator.New()
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			for range 200 {
				for _, l := range []string{"de", "sv", "en-u-kn"} {
					if n, err := c.Compare([]string{l}, quickjs.CollatorOptions{}, "apple", "Zoe"); err != nil || n != -1 {
						t.Errorf("%s: got %d, %v", l, n, err)
						return
					}
				}
			}
		})
	}
	wg.Wait()
}

// render runs body, which returns a JSON value, twice on one engine and
// returns the output and the log.
func render(t *testing.T, setup, body string, opts ...quickjs.Option) (out, logs string) {
	t.Helper()
	var log bytes.Buffer
	rt, err := quickjs.New(quickjs.Config{
		Bundle: []byte(setup + `;const attempt = (fn) => { try { return fn(); } catch (e) { return e.name; } };
			globalThis.__render = () => { __hostWrite(JSON.stringify((() => {` + body + `})())); __hostDone(); };`),
		PoolSize: 1,
		Logger:   slog.New(slog.NewTextHandler(&log, nil)),
	}, opts...)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer func() { _ = rt.Close() }()
	first := renderOnce(t, rt)
	if second := renderOnce(t, rt); second != first {
		t.Errorf("second render = %s, first = %s", second, first)
	}
	return first, log.String()
}

func renderOnce(t testing.TB, rt *quickjs.Runtime) string {
	t.Helper()
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
	var out bytes.Buffer
	load := func(context.Context, int, string) (any, error) { return nil, nil }
	if err := rt.Render(t.Context(), req, load, &out); err != nil {
		t.Fatalf("Render: %v", err)
	}
	return out.String()
}

func TestSSR(t *testing.T) {
	const names = `const names = ["Zoe", "zebra", "Öl", "Ofen", "Apple", "apple", "Äpfel"];`
	const intl = `globalThis.Intl.NumberFormat = class { format(n) { return "nf:" + n; } };`
	for _, tt := range []struct {
		name, setup, body, want string
	}{
		{"localeCompare", names, `return ["de", "en", undefined].map((l) => names.toSorted((a, b) => a.localeCompare(b, l)).join(" "));`,
			`["Äpfel apple Apple Ofen Öl zebra Zoe","Äpfel apple Apple Ofen Öl zebra Zoe","Äpfel apple Apple Ofen Öl zebra Zoe"]`},
		{"compare is bound", names, `const c = new Intl.Collator("de"); return [names.toSorted(c.compare).join(" "), c.compare === c.compare, c.compare.name];`,
			`["Äpfel apple Apple Ofen Öl zebra Zoe",true,""]`},
		{"numeric", "", `return [["a10", "a2"].toSorted(new Intl.Collator("en", { numeric: true }).compare), "a10".localeCompare("a2", "en"), "a10".localeCompare("a2", "en-u-kn")];`,
			`[["a2","a10"],-1,1]`},
		{"sensitivity", "", `return ["base", "accent", "case", "variant"].map((sensitivity) => ["á", "A"].map((s) => "a".localeCompare(s, "en", { sensitivity })));`,
			`[[0,0],[-1,0],[0,-1],[-1,-1]]`},
		{"resolvedOptions", "", `return new Intl.Collator(["xx", "de-AT"], { sensitivity: "base", numeric: 1 }).resolvedOptions();`,
			`{"locale":"de","usage":"sort","sensitivity":"base","ignorePunctuation":false,"collation":"default","numeric":true,"caseFirst":"false"}`},
		{"supportedLocalesOf", "", `return [Intl.Collator.supportedLocalesOf(["de-at", "xx"]), Intl.Collator.supportedLocalesOf("xx"), Intl.Collator.supportedLocalesOf()];`,
			`[["de-AT"],[],[]]`},
		{"class shape", "", `const c = Intl.Collator("de"); class Sub extends Intl.Collator {}
			return [c instanceof Intl.Collator, String(c), String(Intl), Object.keys(Intl), Intl.Collator.length, new Sub("de") instanceof Sub, new Sub("de").compare("b", "a")];`,
			`[true,"[object Intl.Collator]","[object Intl]",[],0,true,1]`},
		{"errors", "", `return [() => new Intl.Collator("en_US"), () => new Intl.Collator(null), () => new Intl.Collator([1]), () => new Intl.Collator("en", null),
				() => new Intl.Collator("en", { sensitivity: "x" }), () => new Intl.Collator("en", { usage: "x" }), () => new Intl.Collator("en", { collation: "a" }),
				() => "a".localeCompare("b", "en_US"), () => Intl.Collator.prototype.compare, () => new Intl.Collator().compare(Symbol(), "a"),
				() => Intl.Collator.supportedLocalesOf("e")].map(attempt);`,
			`["RangeError","TypeError","TypeError","TypeError","RangeError","RangeError","RangeError","RangeError","TypeError","TypeError","RangeError"]`},
		{"odd strings", "", `const c = new Intl.Collator("en"); return [c.compare("😀a", "😀b"), c.compare("a\0b", "a\0c"), c.compare("a\nb", "a\nc"), c.compare("\ud800a", "\ud800b"), c.compare("", "a"), c.compare(undefined, "undefined"), c.compare(10, 9)];`,
			`[-1,-1,-1,-1,-1,0,-1]`},
		{"other Intl properties", intl, `return [typeof Intl.Collator, (5).toLocaleString("de"), "Zoe".localeCompare("apple", "de")];`,
			`["function","nf:5",1]`},
		{"renders can't change it", "", `"use strict"; return [() => { Intl.Collator = 1; }, () => { globalThis.Intl = {}; }, () => { Intl.Collator.prototype.resolvedOptions = 1; }, () => { Intl.Collator.x = 1; },
				() => typeof __qjsCollatorCompare].map(attempt);`,
			`["TypeError","TypeError","TypeError","TypeError","undefined"]`},
		{"module scope", `const atLoad = "Zoe".localeCompare("apple", "de");`, `return atLoad;`, `1`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, logs := render(t, tt.setup, tt.body, quickjs.WithCollator(collator.New()))
			if got != tt.want {
				t.Errorf("got  %s\nwant %s", got, tt.want)
			}
			if strings.Contains(logs, "localeCompare") {
				t.Errorf("unexpected warning: %s", logs)
			}
		})
	}
}

func TestSSRWithoutCollator(t *testing.T) {
	got, logs := render(t, "", `return [typeof Intl, "Zoe".localeCompare("apple", "de"), Object.getOwnPropertyNames(globalThis).filter((k) => k.includes("Collator"))];`)
	if want := `["undefined",-1,[]]`; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
	if n := strings.Count(logs, "quickjs.WithCollator(collator.New())"); n != 1 {
		t.Errorf("got %d warnings, want 1: %s", n, logs)
	}
}

func TestFactory(t *testing.T) {
	rt, err := quickjs.Factory(quickjs.Config{PoolSize: 1}, quickjs.WithCollator(collator.New()))(gosolid.RuntimeConfig{
		Bundle: []byte(`globalThis.__render = () => { __hostWrite(typeof Intl.Collator); __hostDone(); };`),
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = rt.Close() }()
	var out bytes.Buffer
	req := gosolid.RenderRequest{URL: "/", Views: []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: "/"}}}
	if err := rt.Render(t.Context(), req, func(context.Context, int, string) (any, error) { return nil, nil }, &out); err != nil {
		t.Fatal(err)
	}
	if out.String() != "function" {
		t.Errorf("typeof Intl.Collator = %s", out.String())
	}
}

func BenchmarkSortSSR(b *testing.B) {
	rt, err := quickjs.New(quickjs.Config{
		Bundle: []byte(`const names = Array.from({ length: 1000 }, (_, i) => "name " + ((i * 7919) % 1000));
			globalThis.__render = () => { names.toSorted((a, b) => a.localeCompare(b, "de")); __hostDone(); };`),
		PoolSize: 1,
		Logger:   slog.New(slog.NewJSONHandler(io.Discard, nil)),
	}, quickjs.WithCollator(collator.New()))
	if err != nil {
		b.Fatal(err)
	}
	defer func() { _ = rt.Close() }()
	for b.Loop() {
		renderOnce(b, rt)
	}
}
