// Matches a pathname against Go `net/http` patterns such as `/machines/{id}`
// and `/docs/{path...}`. The route scanner already rejects patterns that
// conflict, so when two match, the one with a literal segment where the other
// has a param is the more specific, as in Go.

/** A route pattern, split once. */
export interface CompiledPattern {
  readonly pattern: string;
  readonly segments: readonly Segment[];
}

type Segment =
  | { readonly kind: "static"; readonly value: string }
  | { readonly kind: "param"; readonly name: string }
  | { readonly kind: "splat"; readonly name: string }
  /** `{$}`: the path ends here, with a trailing slash. */
  | { readonly kind: "end" };

function split(path: string): string[] {
  return path.split("/").slice(1);
}

/** Splits `pattern` into segments. */
export function compilePattern(pattern: string): CompiledPattern {
  const segments = split(pattern).map((part): Segment => {
    if (part === "{$}") return { kind: "end" };
    const param = /^\{([^}.]+)(\.\.\.)?\}$/.exec(part);
    if (param?.[1] === undefined) return { kind: "static", value: part };
    return param[2] === undefined ? { kind: "param", name: param[1] } : { kind: "splat", name: param[1] };
  });
  return { pattern, segments };
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The params `pathname` gives `compiled`, or undefined when it doesn't match.
 * A pattern ending in `/` matches anything under it, as in Go.
 */
export function matchPattern(compiled: CompiledPattern, pathname: string): Record<string, string> | undefined {
  const parts = split(pathname);
  const params: Record<string, string> = {};
  const { segments } = compiled;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const part = parts[i];
    if (segment === undefined) break;
    switch (segment.kind) {
      case "splat":
        params[segment.name] = parts.slice(i).map(decode).join("/");
        return params;
      case "end":
        return part === "" && i === parts.length - 1 ? params : undefined;
      case "param":
        if (part === undefined || part === "") return undefined;
        params[segment.name] = decode(part);
        break;
      case "static":
        // A trailing slash in the pattern is a subtree wildcard.
        if (segment.value === "" && i === segments.length - 1 && i > 0) return params;
        if (part === undefined || decode(part) !== segment.value) return undefined;
        break;
    }
  }
  return parts.length === segments.length ? params : undefined;
}

function rank(segment: Segment | undefined): number {
  if (segment === undefined) return -1;
  if (segment.kind === "static" || segment.kind === "end") return 2;
  return segment.kind === "param" ? 1 : 0;
}

/** Negative when `a` is more specific than `b`. */
export function compareSpecificity(a: CompiledPattern, b: CompiledPattern): number {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < length; i += 1) {
    const diff = rank(b.segments[i]) - rank(a.segments[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}
