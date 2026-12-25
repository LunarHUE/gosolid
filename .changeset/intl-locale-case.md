---
"@lunarhue/gosolid-intl": patch
---

The README now says that `toLocaleUpperCase()` and `toLocaleLowerCase()` ignore their locale during SSR, which gives wrong letters in Turkish, Azerbaijani and Lithuanian. Change case in a Go loader for those languages.
