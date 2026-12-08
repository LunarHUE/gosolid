//go:build cgo

package quickjs

import (
	"encoding/json"
	"strings"
	"testing"
)

type rawHTML string

// MarshalJSON writes its text without escaping it.
func (r rawHTML) MarshalJSON() ([]byte, error) { return []byte(`"` + string(r) + `"`), nil }

func TestSafeJSON(t *testing.T) {
	evil := "</script><img src=x onerror=alert(1)>&\u2028\u2029"
	for _, v := range []any{
		evil,
		map[string]any{"k": evil, "n": []any{evil, 1}},
		json.RawMessage(`{"k":"` + evil + `"}`),
		rawHTML(evil),
	} {
		b, err := safeJSON(v)
		if err != nil {
			t.Fatal(err)
		}
		if strings.ContainsAny(string(b), "<>&\u2028\u2029") {
			t.Errorf("safeJSON(%T) = %s", v, b)
		}
		var back any
		if err := json.Unmarshal(b, &back); err != nil {
			t.Fatalf("safeJSON(%T) isn't JSON: %v", v, err)
		}
		if !strings.Contains(string(mustMarshalUnescaped(t, back)), evil) {
			t.Errorf("safeJSON(%T) changed the data: %s", v, b)
		}
	}
	if got := string(escapeJSON([]byte(`"a<b"`))); got != `"a\u003cb"` {
		t.Errorf("escapeJSON = %s", got)
	}
}

func mustMarshalUnescaped(t *testing.T, v any) []byte {
	t.Helper()
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		t.Fatal(err)
	}
	// Encode still escapes U+2028 and U+2029; undo that for the check.
	s := strings.NewReplacer(`\u2028`, "\u2028", `\u2029`, "\u2029").Replace(b.String())
	return []byte(s)
}
