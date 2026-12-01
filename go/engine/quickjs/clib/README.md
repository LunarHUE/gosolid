# Vendored quickjs-ng

These files come unmodified from the quickjs-ng v0.18.0 release:

- `quickjs-amalgam.c` and `quickjs.h` from
  https://github.com/quickjs-ng/quickjs/releases/download/v0.18.0/quickjs-amalgam.zip
  (`quickjs-libc.h` from the same zip is left out; the engine doesn't build
  quickjs-libc)
- `LICENSE.quickjs-ng` is `LICENSE` at the `v0.18.0` tag (MIT)

SHA-256:

```
c58c7ee45ac100e89add606aa5a35ddd7648d8252835c5389b9439c9c9fcfc24  quickjs-amalgam.c
6d3879c856551653a1c64fabe52d6d07dc84e97bac3df45848df626702fc30de  quickjs.h
96f73f9d2a16c21a36b418f06073be26e7d6d5e7c1bc99756b21a4f2c74ef171  LICENSE.quickjs-ng
```

To upgrade, replace the three files from the new release, update `Version`
in `clib.go` and the checksums above, and run `go test ./engine/quickjs/...`.
The version test fails if `Version` and the header disagree.
