package quickjs

import (
	"strings"
	"unicode"

	"golang.org/x/net/idna"
)

// urlHost is the profile the URL Standard's "domain to ASCII" asks for with
// beStrict false: nontransitional UTS #46 mapping and NFC, with the bidi and
// joiner checks, and without the hyphen, STD3 and DNS length checks. The idna
// package still refuses a non-ASCII label over 256 characters, four times what
// DNS allows, because its Punycode encoder takes quadratic time.
var urlHost = idna.New(
	idna.MapForLookup(),
	idna.Transitional(false),
	idna.StrictDomainName(false),
	idna.CheckHyphens(false),
	idna.CheckJoiners(true),
	idna.BidiRule(),
)

// hostDomainToASCII serves prelude/url.js, which calls it for hosts with
// non-ASCII characters. It returns "" for a host the URL parser must reject.
func hostDomainToASCII(domain string) (string, error) {
	ascii, err := urlHost.ToASCII(strings.Map(mapUnicode17, domain))
	if err != nil {
		return "", nil //nolint:nilerr // "" tells url.js the host is invalid.
	}
	return ascii, nil
}

// mapUnicode17 maps the characters whose UTS #46 mapping changed between
// Unicode 15 and 17. The idna package has the Unicode 17 tables only when Go
// 1.27 or newer builds it. With the older ones it turns "ẞ" into "ss", which
// is another domain than the "ß" browsers use, and rejects the rest. On Go
// 1.27 this changes nothing, and it can go once go.mod requires that version.
func mapUnicode17(r rune) rune {
	switch {
	case r == 0x1E9E, // ẞ
		r == 0x04C0,
		r >= 0x10A0 && r <= 0x10C5, // Georgian capitals
		r == 0x2132,
		r == 0x2183:
		return unicode.ToLower(r)
	case r == 0x115F, r == 0x1160, r == 0x3164, r == 0xFFA0, // Hangul fillers
		r == 0x17B4, r == 0x17B5,
		r == 0x180E,
		r >= 0x2061 && r <= 0x2063,
		r >= 0x206A && r <= 0x206F,
		r >= 0x1D173 && r <= 0x1D17A:
		return -1 // ignored
	// CJK compatibility ideographs
	case r == 0x2F868:
		return 0x36FC
	case r == 0x2F874:
		return 0x5F53
	case r == 0x2F91F:
		return 0x243AB
	case r == 0x2F95F:
		return 0x7AEE
	case r == 0x2F9BF:
		return 0x45D7
	}
	return r
}
