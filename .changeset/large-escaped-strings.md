---
"@lunarhue/gosolid": patch
---

Render pages whose loader data holds a string with hundreds of thousands of `<`, U+2028 or U+2029 characters, such as 1.5 MB of HTML. The server render ran out of QuickJS's default 32 MiB of memory and answered 500.
