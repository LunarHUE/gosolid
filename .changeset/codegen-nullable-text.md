---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` types `*time.Time` as `string | null` instead of `unknown`, and adds the missing `| null` to `[]byte` and to pointers to types with a `MarshalText` method. A slice of bytes that have their own `MarshalText` or `MarshalJSON`, such as `[]Role` with `type Role uint8`, is now an array instead of `string`. Code that uses these values has to handle `null`.
