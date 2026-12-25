package quickjs

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// parsedHosts returns what new URL("https://<host>/x").host is in the engine
// for each host, or nil where it throws.
func parsedHosts(t *testing.T, hosts []string) []*string {
	t.Helper()
	in, err := json.Marshal(hosts)
	if err != nil {
		t.Fatal(err)
	}
	got := runWebScript(t, `
		return `+string(in)+`.map((host) => {
			try {
				return new URL("https://" + host + "/x").host;
			} catch (e) {
				if (!(e instanceof TypeError)) throw e;
				return null;
			}
		});
	`)
	var out []*string
	if err := json.Unmarshal([]byte(got), &out); err != nil {
		t.Fatalf("unmarshal %q: %v", got, err)
	}
	if len(out) != len(hosts) {
		t.Fatalf("got %d hosts, want %d", len(out), len(hosts))
	}
	return out
}

func show(s *string) string {
	if s == nil {
		return "a TypeError"
	}
	return *s
}

func same(a, b *string) bool {
	return a == b || a != nil && b != nil && *a == *b
}

// The first block holds the hosts of #280 with the values Chromium gives.
func TestURLHostIDNA(t *testing.T) {
	invalid := (*string)(nil)
	tests := []struct {
		host string
		want *string
	}{
		{"B\u00fccher.example", new("xn--bcher-kva.example")},
		{"fa\u00df.example", new("xn--fa-hia.example")},
		{"\uff45\uff58\uff41\uff4d\uff50\uff4c\uff45.com", new("example.com")},
		{"www\u3002example\u3002com", new("www.example.com")},
		{"bu\u0308cher.example", new("xn--bcher-kva.example")},
		{"ex\u00adample.com", new("example.com")},

		{"b%C3%BCcher.example", new("xn--bcher-kva.example")},
		{"b\u00fccher.example:8080", new("xn--bcher-kva.example:8080")},
		{"\uff11\uff12\uff17.1", new("127.0.0.1")},
		{"\U0001f4a9.example", new("xn--ls8h.example")},
		{"\u00ad", invalid},
		{"a\uff0fb.example", invalid},
		{"a\u0000\u00fc.example", invalid},
		{"\u00fc" + strings.Repeat("a", 256), invalid},

		// Go 1.26 needs mapUnicode17 for these.
		{"stra\u1e9ee.example", new("xn--strae-oqa.example")},
		{"\u10a0.example", new("xn--rkj.example")},
		{"a\u3164b.example", new("ab.example")},
		{"\U0002f91f.example", new("xn--hb5j.example")},

		// Hosts in ASCII keep going through as they are.
		{"EXAMPLE.com", new("example.com")},
		{"a_b..example.", new("a_b..example.")},
		{"XN--A.example", new("xn--a.example")},
	}
	hosts := make([]string, len(tests))
	for i, tt := range tests {
		hosts[i] = tt.host
	}
	for i, got := range parsedHosts(t, hosts) {
		if !same(got, tests[i].want) {
			t.Errorf("host %+.40q = %s, want %s", tests[i].host, show(got), show(tests[i].want))
		}
	}
}

// Every way to give a URL a host maps it, and the result parses to itself.
func TestURLHostIDNAEntryPoints(t *testing.T) {
	got := runWebScript(t, `
		const u = new URL("https://a.example/p");
		u.hostname = "bu\u0308cher.example";
		const v = new URL("https://a.example/p");
		v.host = "www\u3002example\u3002com:81";
		const kept = new URL("https://a.example/p");
		kept.hostname = "\ufffd.example";
		return [
			u.href,
			v.href,
			kept.href,
			new URL("//ex\u00adample.com/p", "https://a.example").href,
			URL.parse("https://\ufffd.example/"),
			URL.canParse("https://\ufffd.example/"),
			new URL(u.href).href === u.href,
		];
	`)
	want := `["https://xn--bcher-kva.example/p","https://www.example.com:81/p","https://a.example/p","https://example.com/p",null,false,true]`
	if got != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}

// Browsers run these cases too. See testdata/README.md.
func TestURLHostWebPlatformTests(t *testing.T) {
	b, err := os.ReadFile("testdata/wpt-toascii.json")
	if err != nil {
		t.Fatal(err)
	}
	var entries []json.RawMessage
	if err := json.Unmarshal(b, &entries); err != nil {
		t.Fatal(err)
	}
	var (
		hosts []string
		want  []*string
	)
	for _, raw := range entries {
		if raw[0] != '{' {
			continue // a comment
		}
		var tc struct {
			Input  string  `json:"input"`
			Output *string `json:"output"`
		}
		if err := json.Unmarshal(raw, &tc); err != nil {
			t.Fatal(err)
		}
		hosts = append(hosts, tc.Input)
		want = append(want, tc.Output)
	}
	if len(hosts) == 0 {
		t.Fatal("no cases")
	}
	for i, got := range parsedHosts(t, hosts) {
		if !same(got, want[i]) {
			t.Errorf("host %+q = %s, want %s", hosts[i], show(got), show(want[i]))
		}
	}
}
