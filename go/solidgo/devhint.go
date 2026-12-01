package solidgo

import (
	"fmt"
	"regexp"
)

// browserGlobalRef matches the ReferenceError QuickJS throws when server
// code reads a global only browsers have.
var browserGlobalRef = regexp.MustCompile(`ReferenceError: '?(window|document|navigator|localStorage|sessionStorage)'? is not defined`)

// browserGlobalHint returns a one-line fix for err when server rendering
// failed on a browser-only global, or "" for any other error. Often the code
// comes from a package that doesn't guard its own browser reads.
func browserGlobalHint(err error) string {
	if err == nil {
		return ""
	}
	m := browserGlobalRef.FindStringSubmatch(err.Error())
	if m == nil {
		return ""
	}
	return fmt.Sprintf("%s exists only in the browser: read it inside createEffect(), load the component with clientOnly(), or move it to a *.client.tsx module", m[1])
}
