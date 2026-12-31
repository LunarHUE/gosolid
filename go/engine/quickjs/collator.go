package quickjs

import "errors"

// Collator backs Intl.Collator and String.prototype.localeCompare during
// SSR. Without one, QuickJS has no Intl.Collator and localeCompare compares
// code units. Package engine/quickjs/collator has the implementation most
// apps want. It is separate so that apps that don't import it don't link its
// collation tables:
//
//	quickjs.Factory(quickjs.Config{}, quickjs.WithCollator(collator.New()))
//
// Every engine in the pool calls the same Collator, so its methods must be
// safe for concurrent use. They run on the render goroutine, inside the call
// from JS, and must not block. JS has already checked the options against
// the values ECMA-402 allows, but not the locales. An error wrapping
// [ErrInvalidLocale] becomes a RangeError in JS, and any other error an Error.
//
// Setting a Collator defines globalThis.Intl with only a Collator on it. Code
// that sees Intl and expects NumberFormat too still needs
// @lunarhue/gosolid-intl, which adds to the same object.
type Collator interface {
	// Compare returns a negative number, zero or a positive number as a
	// sorts before, with or after b. A call from JS passes the locale and
	// options ResolvedOptions returned.
	Compare(locales []string, opts CollatorOptions, a, b string) (int, error)
	// ResolvedOptions picks the first locale it supports, or its default
	// one, and fills in every option opts leaves unset.
	ResolvedOptions(locales []string, opts CollatorOptions) (ResolvedCollatorOptions, error)
	// SupportedLocalesOf returns the canonical form of each locale that
	// ResolvedOptions wouldn't replace with the default one.
	SupportedLocalesOf(locales []string) ([]string, error)
}

// ErrInvalidLocale means a string is not a well-formed BCP 47 language tag.
var ErrInvalidLocale = errors.New("invalid language tag")

// CollatorOptions are the options of an Intl.Collator. An empty string or a
// nil pointer means the caller didn't set the option.
type CollatorOptions struct {
	Usage             string `json:"usage,omitempty"`       // "sort" or "search"
	Sensitivity       string `json:"sensitivity,omitempty"` // "base", "accent", "case" or "variant"
	IgnorePunctuation *bool  `json:"ignorePunctuation,omitempty"`
	Collation         string `json:"collation,omitempty"` // such as "phonebk"
	Numeric           *bool  `json:"numeric,omitempty"`
	CaseFirst         string `json:"caseFirst,omitempty"` // "upper", "lower" or "false"
}

// ResolvedCollatorOptions is what Intl.Collator.prototype.resolvedOptions
// returns.
type ResolvedCollatorOptions struct {
	Locale            string `json:"locale"`
	Usage             string `json:"usage"`
	Sensitivity       string `json:"sensitivity"`
	IgnorePunctuation bool   `json:"ignorePunctuation"`
	Collation         string `json:"collation"` // "default" unless a variant was asked for
	Numeric           bool   `json:"numeric"`
	CaseFirst         string `json:"caseFirst"`
}
