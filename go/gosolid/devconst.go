package gosolid

// Dev server protocol. The Vite plugin serves these under the dev proxy
// URL. The App fetches them itself and never forwards a browser to them.
const (
	// DevInternalPrefix is the path prefix of the Vite plugin's endpoints
	// for the Go server. [App.ServeHTTP] answers 404 for it.
	DevInternalPrefix = "/__gosolid/"
	// DevRoutesPath serves the live route manifest. It should answer a
	// matching If-None-Match with 304, and its ETag should change whenever
	// either the routes or the SSR bundle changes.
	DevRoutesPath = DevInternalPrefix + "routes.json"
	// DevSSRPath serves the live SSR bundle. With one or more route query
	// parameters, each a route ID, it holds only those routes and the
	// not-found route.
	DevSSRPath = DevInternalPrefix + "ssr.js"
	// DevServerReadyPath takes a POST when the Go server starts, so Vite
	// can tell open tabs to refetch their data.
	DevServerReadyPath = DevInternalPrefix + "server-ready"
	// DevSymbolicatePath takes a POST with a QuickJS stack trace and returns
	// it rewritten with the dev ssr.js bundle's source map: `stack` has paths
	// from the app root, `overlay` absolute ones for Vite's error overlay.
	DevSymbolicatePath = DevInternalPrefix + "symbolicate"
	// HeaderSSRRev carries the SSR bundle's revision on DevRoutesPath
	// responses. A new value makes the App fetch DevSSRPath again for each
	// set of routes it renders.
	HeaderSSRRev = "X-GoSolid-SSR-Rev"
)

// SSRReadyMessage is the message of the record dev mode logs each time it
// builds a Runtime from a new SSR bundle, with the IDs of the routes it
// was built for, space-separated, as "route", their count as "routes", and
// the build time in milliseconds as "ms".
const SSRReadyMessage = "ssr ready"

// DevSourceChangedEvent is the HMR event the Vite plugin sends when a
// watched source file changes. The dev error page reloads on it, so fixing
// the file that broke a render brings the page back.
const DevSourceChangedEvent = "gosolid:source-changed"
