/** A canonical BCP 47 tag without its extensions: `de-ch-u-nu-latn` is `de-CH`. Throws a RangeError on an invalid tag. */
export function baseLocale(tag: string): string {
  return new Intl.Locale(tag).baseName;
}

// The first subtag. `Intl.Locale` has no language for "und", undefined or "" depending on the engine.
const languageOf = (tag: string): string => baseLocale(tag).split("-", 1)[0] ?? "und";

/** The script `tag` is written in, from the tag or CLDR's likely subtags: `Hant` for `zh-TW`. */
export function likelyScript(tag: string): string | undefined {
  return new Intl.Locale(tag).maximize().script;
}

/**
 * The tags whose CLDR data can stand in for `tag`, best first. `zh-HK` gives
 * `zh-HK`, `zh-Hant-HK`, `zh-Hant`, then `zh`. The bare language comes last
 * unless it is written in the same script. An undetermined language has root
 * data only, so `und-US` gives `und-US`, then `und`.
 */
export function localeCandidates(tag: string): string[] {
  const { baseName, region } = new Intl.Locale(tag);
  const language = languageOf(tag);
  if (language === "und") return [...new Set([baseName, language])];
  const script = likelyScript(tag);
  const candidates = [baseName];
  if (region !== undefined) {
    if (likelyScript(`${language}-${region}`) === script) candidates.push(`${language}-${region}`);
    if (script !== undefined) candidates.push(`${language}-${script}-${region}`);
  }
  if (likelyScript(language) === script) candidates.push(language);
  if (script !== undefined) candidates.push(`${language}-${script}`);
  candidates.push(language);
  return [...new Set(candidates)];
}

/**
 * Orders the CLDR files `tags` so that a tag without a script keeps the script
 * CLDR gives it, and adds the files that needs.
 *
 * FormatJS registers `sr-Latn` for `sr-RS` and `sr` too, and the first file to
 * claim a tag keeps it. `sr` claims only itself, so `sr` with `sr-Latn` needs
 * `sr-Cyrl` ahead of both. Nothing is added when only one script of a
 * language is bundled. `exists` tells which files there are.
 */
export function orderLocaleData(tags: Iterable<string>, exists: (tag: string) => boolean): string[] {
  const files = new Set(tags);
  // `files` grows while this runs, so added files are checked as well.
  for (const file of files) {
    const { language, region = "" } = new Intl.Locale(file).maximize();
    const written = [...files].filter((other) => languageOf(other) === language);
    for (const alias of [language, `${language}-${region}`]) {
      const script = likelyScript(alias);
      if (script === likelyScript(file) || !written.some((other) => likelyScript(other) === script)) continue;
      const claimed = written.some((other) =>
        alias === language
          ? misclaims(other) === 0
          : other !== language && likelyScript(other) === script && new Intl.Locale(other).maximize().region === region,
      );
      if (claimed) continue;
      const added = (alias === language ? [`${language}-${script}`] : [`${language}-${script}-${region}`, `${language}-${script}`]).find(exists);
      if (added !== undefined) files.add(added);
    }
  }
  // oxlint-disable-next-line unicorn/no-array-sort -- a copy, and ES2022 has no toSorted.
  return [...files].sort((a, b) => misclaims(a) - misclaims(b));
}

// How far back `file` has to load: 0 when each scriptless tag it claims is
// written in its script, 1 when only the bare language isn't, 2 otherwise.
function misclaims(file: string): 0 | 1 | 2 {
  const { language, region, script } = new Intl.Locale(file).maximize();
  if (likelyScript(`${language}-${region}`) !== script) return 2;
  return likelyScript(language) === script ? 0 : 1;
}
