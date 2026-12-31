//go:build cgo

package quickjs

import (
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Option changes the [Config] passed to [New] or [Factory].
type Option func(*Config)

// WithCollator sets [Config.Collator].
func WithCollator(c Collator) Option {
	return func(cfg *Config) { cfg.Collator = c }
}

func (cfg Config) with(opts []Option) Config {
	for _, o := range opts {
		o(&cfg)
	}
	return cfg
}

// maxCollatorConfigs bounds collatorHost.configs. A page uses a handful.
const maxCollatorConfigs = 64

// collatorHost serves prelude/collator.js in one engine.
type collatorHost struct {
	c Collator
	// configs holds decoded resolved options, keyed by the JSON that JS sends
	// with every comparison.
	configs map[string]collatorConfig
}

type collatorConfig struct {
	locales []string
	opts    CollatorOptions
}

// options resolves the options of a new Intl.Collator.
func (h *collatorHost) options(arg string) (string, error) {
	var req struct {
		Locales []string        `json:"locales"`
		Options CollatorOptions `json:"options"`
	}
	if err := json.Unmarshal([]byte(arg), &req); err != nil {
		return "", fmt.Errorf("Intl.Collator: %w", err)
	}
	return collatorReply(h.c.ResolvedOptions(req.Locales, req.Options))
}

// supported serves Intl.Collator.supportedLocalesOf.
func (h *collatorHost) supported(arg string) (string, error) {
	var locales []string
	if err := json.Unmarshal([]byte(arg), &locales); err != nil {
		return "", fmt.Errorf("Intl.Collator: %w", err)
	}
	out, err := h.c.SupportedLocalesOf(locales)
	if out == nil {
		out = []string{}
	}
	return collatorReply(out, err)
}

// collatorReply encodes a result for prelude/collator.js: '+' then JSON, or
// 'R' then a RangeError message.
func collatorReply[T any](v T, err error) (string, error) {
	if errors.Is(err, ErrInvalidLocale) {
		return "R" + err.Error(), nil
	}
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return "+" + string(b), nil
}

// compare serves Intl.Collator.prototype.compare. arg is "<resolved options
// as JSON>\n<length of a in UTF-16 units>\n<a><b>".
func (h *collatorHost) compare(arg string) (string, error) {
	key, rest, ok := strings.Cut(arg, "\n")
	size, text, ok2 := strings.Cut(rest, "\n")
	units, err := strconv.Atoi(size)
	if !ok || !ok2 || err != nil {
		return "", errors.New("Intl.Collator: malformed host call")
	}
	cfg, err := h.config(key)
	if err != nil {
		return "", err
	}
	split := utf16Offset(text, units)
	n, err := h.c.Compare(cfg.locales, cfg.opts, text[:split], text[split:])
	if err != nil {
		return "", err
	}
	switch {
	case n < 0:
		return "-1", nil
	case n > 0:
		return "1", nil
	}
	return "0", nil
}

func (h *collatorHost) config(key string) (collatorConfig, error) {
	if cfg, ok := h.configs[key]; ok {
		return cfg, nil
	}
	var r ResolvedCollatorOptions
	if err := json.Unmarshal([]byte(key), &r); err != nil {
		return collatorConfig{}, fmt.Errorf("Intl.Collator: %w", err)
	}
	cfg := collatorConfig{
		locales: []string{r.Locale},
		opts: CollatorOptions{
			Usage:             r.Usage,
			Sensitivity:       r.Sensitivity,
			IgnorePunctuation: &r.IgnorePunctuation,
			Collation:         r.Collation,
			Numeric:           &r.Numeric,
			CaseFirst:         r.CaseFirst,
		},
	}
	if h.configs == nil || len(h.configs) >= maxCollatorConfigs {
		h.configs = make(map[string]collatorConfig)
	}
	// key is a slice of the whole argument, which holds both strings.
	h.configs[strings.Clone(key)] = cfg
	return cfg, nil
}

// utf16Offset returns the byte offset in s of its n-th UTF-16 unit.
func utf16Offset(s string, n int) int {
	for i, r := range s {
		if n <= 0 {
			return i
		}
		n -= utf16.RuneLen(r)
	}
	return len(s)
}
