import { readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

/** The id of the fallback route that `not-found.tsx` makes. The Go server never matches it by path. */
export const NOT_FOUND_ROUTE_ID = "not-found";

/**
 * The path the not-found route gets in routes.json. The server never matches
 * it, but it must still be a valid pattern that conflicts with no other route.
 */
export const NOT_FOUND_ROUTE_PATH = "/_not-found";

/** One page route found in the routes folder. */
export interface ScannedRoute {
  /**
   * Stable across builds: the URL path in file-route form, with groups left
   * out, such as `/`, `/machines/[id]`, `/docs/[...path]` or
   * `/docs/[[...path]]`. The not-found route's id is `not-found`.
   */
  readonly id: string;
  /** A Go `net/http` pattern, such as `/machines/{id}` or `/docs/{path...}`. */
  readonly path: string;
  /** The names of the `{param}` segments in `path`, in order. */
  readonly params: readonly string[];
  /**
   * Set when the route ends in an optional catch-all `[[...name]]`. `path`
   * ends in `{name...}`, and the route also matches the path without that
   * segment, `/docs` for `/docs/{name...}` or `/` for `/{name...}`, with the
   * param set to `""`.
   */
  readonly optionalSplat?: true;
  /** The page file, relative to the app root. */
  readonly module: string;
  /** The layout files that wrap the page, outermost first. */
  readonly layouts: readonly string[];
  /** The `error.tsx` files in scope, outermost first. The last one is the nearest. */
  readonly errors: readonly string[];
  /**
   * For each of `errors`, the level its boundary wraps: the index into
   * `[...layouts, page]` of the first module under it. An `error.tsx` catches
   * what renders below its own folder's layout, so a folder's layout stays
   * outside its boundary.
   */
  readonly errorLevels: readonly number[];
  /**
   * Set when the page is `page.client.tsx`: only the browser renders it. The
   * server renders its layouts around an empty page, and routes.json takes
   * `meta` from the layouts alone.
   */
  readonly clientOnly?: true;
}

/** What the scanner found, sorted by id so the output is the same on every machine. */
export interface ScannedRoutes {
  readonly routes: readonly ScannedRoute[];
  /**
   * The root layout, `layout.tsx` at the top of the routes folder, relative
   * to the app root. Every route's first layout when it exists. It renders
   * once, above every view, and may export the `Document` the server
   * renders around the app.
   */
  readonly layout?: string;
}

/**
 * The routes `ids` names, plus the not-found route, in scan order: what a
 * dev server bundle for those routes needs. A route's layouts and error
 * modules come with it. Ids that no route has are skipped. Undefined `ids`
 * keeps every route.
 */
export function scopeRoutes(scanned: ScannedRoutes, ids: readonly string[] | undefined): ScannedRoutes {
  if (ids === undefined) return scanned;
  return { ...scanned, routes: scanned.routes.filter((route) => route.id === NOT_FOUND_ROUTE_ID || ids.includes(route.id)) };
}

/** Where the scanner looks. */
export interface ScanRoutesOptions {
  /** The app root that `routesDir` and every module path are relative to. Defaults to the working directory. */
  readonly root?: string;
}

type Special = "page" | "layout" | "error" | "not-found";

type Segment =
  | { readonly kind: "group" }
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "param"; readonly name: string }
  | { readonly kind: "splat"; readonly name: string; readonly optional: boolean };

const specials: readonly string[] = ["page", "layout", "error", "not-found"] satisfies Special[];
const isSpecial = (name: string): name is Special => specials.includes(name);
// Go requires a wildcard name to be an identifier.
const paramName = /^[\p{L}_][\p{L}\p{N}_]*$/u;
// Characters that would change the meaning of a net/http pattern, or that a
// browser escapes before the path reaches the server.
const badLiteral = /[[\]{}()%?#\s\\]/;

function parseSegment(segment: string, file: string): Segment {
  const fail = (why: string): never => {
    throw new Error(`gosolid[GS201]: ${file}: folder "${segment}" ${why}.`);
  };
  if (segment.startsWith("(") || segment.endsWith(")")) {
    if (!/^\([^()[\]{}/\\]+\)$/.test(segment)) fail("is not a valid route group. Write a group as (name)");
    return { kind: "group" };
  }
  if (segment.startsWith("[[")) {
    const name = segment.slice(5, -2);
    if (!segment.startsWith("[[...") || !segment.endsWith("]]") || !paramName.test(name)) {
      fail("is not a valid optional catch-all. Write it as [[...name]], where name is an identifier");
    }
    return { kind: "splat", name, optional: true };
  }
  if (segment.startsWith("[...")) {
    const name = segment.slice(4, -1);
    if (!segment.endsWith("]") || !paramName.test(name)) fail("is not a valid splat. Write it as [...name], where name is an identifier");
    return { kind: "splat", name, optional: false };
  }
  if (segment.startsWith("[")) {
    const name = segment.slice(1, -1);
    if (!segment.endsWith("]") || !paramName.test(name)) fail("is not a valid param. Write it as [name], where name is an identifier");
    return { kind: "param", name };
  }
  if (badLiteral.test(segment)) fail("has a character that can't appear in a route path");
  return { kind: "literal", value: segment };
}

interface Folder {
  readonly dir: string;
  readonly files: Partial<Record<Special, string>>;
}

/** Whether `file` is a `page.client.tsx` or `page.client.ts`, which only the browser renders. */
export const isClientPage = (file: string): boolean => /(^|\/)page\.client\.tsx?$/.test(file);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Builds the route list from file paths relative to the routes folder, written
 * with `/`. `routesDir` is the routes folder relative to the app root, and
 * prefixes every module path. Throws on a malformed folder name, a splat or
 * optional catch-all that isn't last, or two routes net/http would call
 * conflicting.
 *
 * Files other than `page`, `page.client`, `layout`, `error` and `not-found`
 * (`.tsx` or `.ts`) are left alone, so components can sit beside the routes that use them.
 */
export function routesFromFiles(files: readonly string[], routesDir: string): ScannedRoutes {
  const base = routesDir.replace(/\\/g, "/").replace(/\/+$/, "");
  const modulePath = (file: string): string => (base === "" || base === "." ? file : `${base}/${file}`);

  const folders = new Map<string, Folder>();
  for (const file of files) {
    const parts = file.split("/");
    const name = parts.pop() ?? "";
    const kind = name.replace(/\.tsx?$/, "").replace(/^page\.client$/, "page");
    if (kind === name || !isSpecial(kind) || parts.some((part) => part.startsWith("."))) continue;
    const dir = parts.join("/");
    const folder = folders.get(dir) ?? { dir, files: {} };
    folders.set(dir, folder);
    const taken = folder.files[kind];
    if (taken !== undefined && kind === "page" && isClientPage(taken) !== isClientPage(file)) {
      throw new Error(
        `gosolid[GS202]: ${modulePath(taken)} and ${modulePath(file)} are both the page of one folder. Keep page.tsx for a page the server renders, or page.client.tsx for one only the browser renders.`,
      );
    }
    if (taken !== undefined) {
      throw new Error(`gosolid[GS203]: ${modulePath(taken)} and ${modulePath(file)} are both the ${kind} of one folder. Keep one.`);
    }
    folder.files[kind] = file;
  }

  const routes: ScannedRoute[] = [];
  for (const folder of folders.values()) {
    const parts = folder.dir === "" ? [] : folder.dir.split("/");
    const segments = parts.map((part) => parseSegment(part, modulePath(folder.dir)));
    const splatAt = segments.findIndex((segment) => segment.kind === "splat");
    const splat = segments[splatAt];
    if (splat?.kind === "splat" && segments.slice(splatAt + 1).some((segment) => segment.kind !== "group")) {
      const form = splat.optional ? "an optional catch-all [[...name]]" : "a splat [...name]";
      throw new Error(`gosolid[GS204]: ${modulePath(folder.dir)}: ${form} must be the last segment of a route path.`);
    }

    // The layouts and error files at or above the folder, outermost first,
    // and for each error file the count of layouts at or above its folder.
    const layouts: string[] = [];
    const errors: string[] = [];
    const errorLevels: number[] = [];
    for (let depth = 0; depth <= parts.length; depth++) {
      const own = folders.get(parts.slice(0, depth).join("/"))?.files;
      if (own?.layout !== undefined) layouts.push(modulePath(own.layout));
      if (own?.error !== undefined) {
        errors.push(modulePath(own.error));
        errorLevels.push(layouts.length);
      }
    }
    const scope = { layouts, errors, errorLevels };

    const notFound = folder.files["not-found"];
    if (notFound !== undefined) {
      if (segments.some((segment) => segment.kind !== "group")) {
        throw new Error(
          `gosolid[GS205]: ${modulePath(notFound)}: not-found goes at the top of the routes folder or in a top-level route group, since it is the fallback for every path.`,
        );
      }
      routes.push({
        id: NOT_FOUND_ROUTE_ID,
        path: NOT_FOUND_ROUTE_PATH,
        params: [],
        module: modulePath(notFound),
        ...scope,
      });
    }

    const page = folder.files.page;
    if (page === undefined) continue;
    const idParts: string[] = [];
    const pathParts: string[] = [];
    const params: string[] = [];
    for (const segment of segments) {
      if (segment.kind === "group") continue;
      if (segment.kind === "literal") {
        idParts.push(segment.value);
        pathParts.push(segment.value);
        continue;
      }
      if (params.includes(segment.name)) {
        throw new Error(`gosolid[GS206]: ${modulePath(page)}: the param "${segment.name}" appears twice in one route path.`);
      }
      params.push(segment.name);
      if (segment.kind === "param") {
        idParts.push(`[${segment.name}]`);
        pathParts.push(`{${segment.name}}`);
      } else {
        idParts.push(segment.optional ? `[[...${segment.name}]]` : `[...${segment.name}]`);
        pathParts.push(`{${segment.name}...}`);
      }
    }
    routes.push({
      id: `/${idParts.join("/")}`,
      path: `/${pathParts.join("/")}`,
      params,
      ...(splat?.kind === "splat" && splat.optional ? { optionalSplat: true as const } : {}),
      module: modulePath(page),
      ...scope,
      ...(isClientPage(page) ? { clientOnly: true as const } : {}),
    });
  }

  const notFounds = routes.filter((route) => route.id === NOT_FOUND_ROUTE_ID);
  if (notFounds.length > 1) {
    throw new Error(`gosolid[GS207]: ${notFounds.map((route) => route.module).join(" and ")} are both not-found routes. Keep one.`);
  }
  routes.sort((a, b) => compareText(a.id, b.id) || compareText(a.module, b.module));
  checkConflicts(routes);
  const layout = folders.get("")?.files.layout;
  return layout === undefined ? { routes } : { routes, layout: modulePath(layout) };
}

/**
 * Scans `routesDir` and returns its routes. `routesDir` is relative to
 * `options.root`, or absolute. Module paths in the result are relative to the
 * root and use `/` on every OS.
 */
export function scanRoutes(routesDir: string, options: ScanRoutesOptions = {}): ScannedRoutes {
  const root = resolve(options.root ?? ".");
  const dir = resolve(root, routesDir);
  const files: string[] = [];
  const walk = (abs: string, rel: string): void => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(resolve(abs, entry.name), path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk(dir, "");
  return routesFromFiles(files, relative(root, dir).split(sep).join("/"));
}

// ---------------------------------------------------------------------------
// Conflicts, as net/http's ServeMux decides them. Every route is registered as
// GET, and a path ending in "/" (only "/" here) as if it ended in "{$}".
// ---------------------------------------------------------------------------

type PatternSegment = { readonly kind: "literal"; readonly value: string } | { readonly kind: "wild" } | { readonly kind: "multi" };

type Relationship = "equivalent" | "moreGeneral" | "moreSpecific" | "disjoint" | "overlaps";

// "/" stands for the {$} that ends a path ending in a slash.
function patternSegments(path: string): PatternSegment[] {
  if (path === "/") return [{ kind: "literal", value: "/" }];
  return path
    .slice(1)
    .split("/")
    .map((part) => {
      if (part.endsWith("...}")) return { kind: "multi" };
      if (part.startsWith("{")) return { kind: "wild" };
      return { kind: "literal", value: part };
    });
}

function compareSegments(a: PatternSegment, b: PatternSegment): Relationship {
  if (a.kind === "multi" && b.kind === "multi") return "equivalent";
  if (a.kind === "multi") return "moreGeneral";
  if (b.kind === "multi") return "moreSpecific";
  if (a.kind === "wild" && b.kind === "wild") return "equivalent";
  if (a.kind === "wild") return b.kind === "literal" && b.value === "/" ? "disjoint" : "moreGeneral";
  if (b.kind === "wild") return a.value === "/" ? "disjoint" : "moreSpecific";
  return a.value === b.value ? "equivalent" : "disjoint";
}

function combine(a: Relationship, b: Relationship): Relationship {
  if (a === "equivalent") return b;
  if (a === "disjoint" || b === "disjoint") return "disjoint";
  if (a === "overlaps") return "overlaps";
  if (b === "equivalent") return a;
  return a === b ? a : "overlaps";
}

function comparePaths(p1: string, p2: string): Relationship {
  const a = patternSegments(p1);
  const b = patternSegments(p2);
  const aMulti = a.at(-1)?.kind === "multi";
  const bMulti = b.at(-1)?.kind === "multi";
  if (a.length !== b.length && !aMulti && !bMulti) return "disjoint";
  let rel: Relationship = "equivalent";
  const shared = Math.min(a.length, b.length);
  for (let i = 0; i < shared; i++) {
    const sa = a[i];
    const sb = b[i];
    if (sa === undefined || sb === undefined) break;
    rel = combine(rel, compareSegments(sa, sb));
    if (rel === "disjoint") return rel;
  }
  if (a.length === b.length) return rel;
  if (a.length < b.length && aMulti) return combine(rel, "moreGeneral");
  if (b.length < a.length && bMulti) return combine(rel, "moreSpecific");
  return "disjoint";
}

/**
 * The path an optional catch-all route also matches: `path` without its last
 * segment, `/docs` for `/docs/{slug...}` and `/` for `/{slug...}`.
 */
export const optionalSplatBase = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

/** The patterns Go registers for a route: its path, and for an optional catch-all its base too. */
const routePatterns = (route: ScannedRoute): string[] => (route.optionalSplat === true ? [route.path, optionalSplatBase(route.path)] : [route.path]);

function checkConflicts(routes: readonly ScannedRoute[]): void {
  for (let i = 0; i < routes.length; i++) {
    for (let j = i + 1; j < routes.length; j++) {
      const a = routes[i];
      const b = routes[j];
      if (a === undefined || b === undefined) continue;
      for (const pa of routePatterns(a)) {
        for (const pb of routePatterns(b)) {
          const rel = comparePaths(pa, pb);
          if (rel === "equivalent") {
            throw new Error(
              `gosolid[GS208]: ${a.module} (${pa}) and ${b.module} (${pb}) match the same paths. Route groups add no URL segment, param names don't tell routes apart, and [[...name]] also matches the path without it.`,
            );
          }
          if (rel === "overlaps") {
            throw new Error(
              `gosolid[GS209]: ${a.module} (${pa}) and ${b.module} (${pb}) both match some paths and neither is more specific, so net/http would refuse them.`,
            );
          }
        }
      }
    }
  }
}
