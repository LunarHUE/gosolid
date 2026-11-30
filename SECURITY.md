# Security

## Reporting a vulnerability

Please don't open a public issue. Report it in private through GitHub: on the
repository's **Security** tab, choose **Report a vulnerability**.

Include what you found, how to reproduce it and which versions it affects:
the Go module tag, the npm package versions, or both. A small reproduction
helps more than anything else.

You'll get a reply within a week. If the report holds up, we fix it, publish
a release and credit you in the advisory unless you'd prefer we didn't.

## Scope

SolidGo's server runs untrusted requests through Go middleware and renders
HTML inside an embedded JavaScript engine. These count as vulnerabilities:

- A request that skips the middleware chain on SSR or on `/_data`.
- Script injection through the data SolidGo streams into `<script>` tags.
- State from one request leaking into another through a pooled engine.
- Loader error text or server-side details reaching the client.
- A crash or hang of the server from a crafted request.

Bugs in an app's own middleware or loaders are the app's to fix.

## Supported versions

Fixes go into the latest release of the Go module and of the npm packages.
Before 1.0, older versions get no patches.
