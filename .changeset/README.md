# Changesets

This folder holds [Changesets](https://github.com/changesets/changesets) files. Each one names the packages a change touches, the semver bump each gets, and a line for the changelog.

Run `bun run changeset` to add one, and commit the file with your change. `@lunarhue/solidgo` and `@lunarhue/solidgo-vite` are versioned together, so a bump to one bumps both.
