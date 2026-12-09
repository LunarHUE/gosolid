# Contributing

Thanks for looking. This is a small project with a few firm habits, and they
are all written down here. What CI enforces is marked as such.

## Setup

The repo has two halves: a Go module in `go/` and the npm packages in
`packages/`. You need:

- [Go](https://go.dev) at the version in `go/go.mod`, plus a C compiler,
  since the quickjs-ng engine builds with cgo.
- [golangci-lint](https://golangci-lint.run) v2.
- [Bun](https://bun.sh) at the version in `package.json`'s `packageManager`
  field.
- Node at the version in `.node-version`.

With Nix, `nix develop` gives you all of them. `nix develop .#e2e` adds the
system libraries Playwright's browsers need.

```sh
bun install
```

Packages read each other from source, so you never build before you test.

## The checks

CI runs these on every pull request. Run them before you push.

TypeScript, from the repo root:

```sh
bun run typecheck
bun run lint
bun run check:skills
bun run test
bun run build
bun run check:package
bun run check:consumer-types
bun run size
```

`check:package`, `check:consumer-types` and `size` read the build output, so
run them after `build`.

Go, from `go/`:

```sh
go vet ./...
go test -race ./...
golangci-lint run ./...
```

A pull request that changes only docs (Markdown, licenses, changesets and
issue templates) skips all of them in CI.

## How work lands

1. **Open an issue first.** Say what is wrong or missing and what done looks
   like. For a bug, a failing test or a small reproduction is the best
   description there is. Typos and one-line fixes can skip this.
2. **One pull request per issue**, against `main`, with `Closes #<issue>` in
   the description.
3. **Small commits**, one logical change each, with a short imperative subject:
   "Cancel loaders when /_data disconnects", not "fixes" or "Updated data.go".
4. **Add a changeset** if your change reaches a published npm package. See
   below.

A pull request merges when the checks pass and a maintainer has read it.

## Changesets

Every pull request that changes what `@lunarhue/gosolid` or
`@lunarhue/gosolid-vite` ships needs a changeset. CI fails without one.

```sh
bun run changeset
```

Pick the packages you changed and write one or two sentences for the people
who use them. Say what changed for them, not what you did to the code.

- **patch**: a fix, or anything that changes no one's code.
- **minor**: a breaking change or a new feature. Until 1.0 a minor may break.

The npm packages share one version, so the bump you pick applies to both at
release.

Changesets don't cover the Go module. The check looks only at files a
published npm package ships, so a Go-only change passes without one. Go
releases are tags, described under Releases below.

A package change no user can see, such as a refactor, a test or a comment,
needs no changeset. Ask a maintainer to add the `no-changeset` label and the
check passes.

## Contract fixtures

Go and the router both read `contract/`: the `routes.json` shape and the
`/_data` NDJSON frames. If you change either format, update the fixtures in
the same pull request so `go test` and `vitest` both see the change. A pull
request that changes one side alone should fail the other side's tests.

## Releases

Maintainers do these, by hand for now.

### npm

1. Each merge to `main` updates a "Version Packages" pull request. It collects
   the pending changesets, bumps the versions and writes the changelogs. Merge
   it when you want a release.
2. Wait for CI on `main`. Then, on an up-to-date `main`, log in to npm and
   publish:

   ```sh
   npm login
   bun run release
   ```

`bun run release` builds, packs each package and publishes the tarballs in
dependency order with `--no-git-tag`, so it doesn't create five per-package
tags on top of the Go release tag below. It skips versions already on npm, so
it is safe to run again after a failure. Never run `npm publish` inside a
package folder. That ships `workspace:` versions nobody can install.

To see what would ship without publishing, pack into an empty folder:

```sh
bun run release:pack --out-dir /tmp/gosolid-pack --dry-run
```

`@lunarhue/gosolid-cli` gets its binary from six platform packages,
`@lunarhue/gosolid-cli-<os>-<cpu>`, that aren't in the workspace.
`bun run release` cross-compiles `go/cmd/gosolid` into them with
`bun run release:cli` and publishes each before Changesets publishes the CLI,
so the CLI never points at a missing version. They take the CLI's version,
which the fixed group keeps in step with the other packages, and
`bun run version` pins the CLI's `optionalDependencies` to it. To check them
without publishing:

```sh
bun run release:cli --out-dir /tmp/gosolid-cli --dry-run
```

`--binaries <dir>` packs prebuilt binaries from `<dir>/<goos>_<goarch>/`
instead of building.

### Go

The module lives in a subdirectory, so its tags carry the `go/` prefix. Tag
the release commit on `main` and push the tag:

```sh
git tag go/v0.1.0
git push origin go/v0.1.0
```

`go get github.com/lunarhue/gosolid/go@v0.1.0` then resolves it. Always push
the `go/v*` tag by itself (`git push origin go/vX.Y.Z`), never bundled with
`git push --tags` or `--follow-tags`: GitHub Actions silently skips tag
workflow triggers when a single push creates more than three tags. The tag
runs `.github/workflows/go-release.yml`, which builds the `gosolid` CLI for
Linux, macOS and Windows on x64 and arm64 and attaches the archives and
`checksums.txt` to a GitHub release named after the tag. A tag with a `-`,
such as `go/v0.2.0-rc.1`, makes a prerelease. Run the workflow by hand from
the Actions tab with no `tag` input to build the archives as a dry run, or
pass an existing `go/v*` tag (such as `go/v0.2.0`) to publish or re-upload
that tag's GitHub release. Until 1.0,
bump the minor for a breaking change and the patch for anything else. A tag
is permanent once the Go module proxy has seen it, so never move or reuse one.

When a release changes both halves, publish npm and tag Go from the same
commit.

## Size

Each npm entry point has a limit in its package's size-limit config
(`package.json` or `.size-limit.mjs`), and `bun run size` fails when an entry
goes over. The router's browser checks read `isServer` as `false`, like an
app's client build.

- A feature should cost nothing for people who don't use it. Put it in its own
  entry point before you put it in core.
- A limit guards against broken tree-shaking or accidental bloat. It is not a
  budget to chase byte by byte. Keep limits at round `0.5 kB` or `1 kB` steps
  with generous headroom, so normal fixes don't churn CI. If a feature needs
  more room, raise the limit in the same pull request and say by how much and
  why.
- Readable code wins over a few bytes. Don't golf core to stay under.

## Code style

### TypeScript

oxlint enforces most of it. The rest:

- Strict mode. No `any`, and no cast where a type guard works.
- Write code that reads at a glance. `while (true)`, not `for (;;)`.
- Component props are a named interface. Don't destructure Solid props, since
  that drops reactivity.
- Comments say why, not what.

### Go

golangci-lint enforces most of it. The rest:

- The `gosolid` package stays free of cgo and external dependencies. Engine
  code goes under `engine/`.
- Only the render goroutine calls into QuickJS. Loaders talk to it through
  channels.
- Pass `context.Context` first and honour cancellation. A client that
  disconnects from `/_data` must stop every loader it started.
- Return errors, don't panic. Loader error text never reaches the client.

## Tests

- TypeScript unit tests sit next to the file they test as `*.test.ts`. Type
  tests are `*.test-d.ts`.
- Go tests sit next to their package as `*_test.go` and must pass under
  `-race`.
- The e2e suite in `e2e/` drives real browsers against compiled Go binaries.
- A bug fix comes with a regression test that fails without the fix.

## Security

Don't open a public issue for a vulnerability. [SECURITY.md](SECURITY.md)
says how to report one.
