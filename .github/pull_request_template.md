Closes #

## What changed

<!-- What a user of GoSolid will notice, then anything a reviewer should know. -->

## Checklist

- [ ] The TypeScript checks pass (`typecheck`, `lint`, `test`, `build`, `check:package`, `check:consumer-types`, `size`)
- [ ] The Go checks pass in `go/` (`go vet`, `go test -race`, `golangci-lint run`)
- [ ] A changeset is added, or this change is Go-only, or invisible to users and needs the `no-changeset` label
- [ ] `contract/` fixtures are updated if `routes.json` or the `/_data` format changed
- [ ] `README.md` or `docs/SPEC.md` is updated if behaviour or API changed
- [ ] Any raised size limit is listed above with the reason
