import { existsSync, lstatSync, readdirSync, readFileSync, statSync, watch as fsWatch, type Dirent } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { codegenWatch } from "./dev.js";

/** The module fields `go list -json` reports for a package. */
export interface GoListModule {
  readonly Path?: string;
  readonly Version?: string;
  readonly Dir?: string;
  readonly GoMod?: string;
  readonly Main?: boolean;
  readonly Replace?: GoListModule;
}

/** The fields of a `go list -deps -json` package the dev watcher reads. */
export interface GoListPackage {
  readonly Dir?: string;
  readonly Standard?: boolean;
  readonly Module?: GoListModule;
  readonly EmbedFiles?: readonly string[];
  readonly EmbedPatterns?: readonly string[];
}

/** The fields the dev watcher asks `go list` for. */
export const GO_LIST_FIELDS = "Dir,Standard,Module,EmbedFiles,EmbedPatterns";

/** The arguments of the `go list` that finds the packages `pkgs` build from, with the dev server's build tags. */
export function goListArgs(tagsFlag: string, pkgs: readonly string[]): string[] {
  return ["list", "-deps", "-e", `-json=${GO_LIST_FIELDS}`, tagsFlag, ...new Set(pkgs)];
}

/**
 * Reads the stream of JSON objects `go list -json` prints. Anything else in
 * the output, such as `go: downloading` lines on stderr, is skipped, and so
 * is an object that doesn't parse.
 */
export function parseGoList(output: string): GoListPackage[] {
  const out: GoListPackage[] = [];
  let i = 0;
  while (i < output.length) {
    // go list starts every object on a line of its own.
    const start = output.charAt(i) === "{" && (i === 0 || output.charAt(i - 1) === "\n") ? i : -1;
    if (start === -1) {
      const next = output.indexOf("\n{", i);
      if (next === -1) break;
      i = next + 1;
      continue;
    }
    let depth = 0;
    let quoted = false;
    let end = -1;
    for (let j = start; j < output.length; j++) {
      const char = output.charAt(j);
      if (quoted) {
        if (char === "\\") j++;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === "{") depth++;
      else if (char === "}" && --depth === 0) {
        end = j + 1;
        break;
      }
    }
    if (end === -1) break;
    try {
      const value: unknown = JSON.parse(output.slice(start, end));
      if (typeof value === "object" && value !== null && !Array.isArray(value)) out.push(value);
    } catch {
      // Not a go list object.
    }
    i = end;
  }
  return out;
}

const inside = (dir: string, file: string): boolean => {
  const rel = relative(dir, file);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const toSlashes = (path: string): string => path.split(sep).join("/");

/**
 * Whether a package's source is the user's own: in the main module or a
 * `go.work` module, or in a module a `replace` points at a local folder.
 * The standard library and the module cache never change under the dev
 * server, so they aren't watched. A package without module information
 * counts when it sits under `goDir`.
 */
export function isLocalPackage(pkg: GoListPackage, goDir: string): boolean {
  if (pkg.Standard === true || pkg.Dir === undefined || pkg.Dir === "") return false;
  const mod = pkg.Module;
  if (mod === undefined) return inside(goDir, pkg.Dir);
  if (mod.Main === true) return true;
  // A replacement by a folder has no version; one by another module has one.
  const replace = mod.Replace;
  return replace !== undefined && (replace.Version === undefined || replace.Version === "") && (replace.Dir ?? "") !== "";
}

/** The `go.work` the go command uses from `goDir`: `GOWORK`, or the nearest one in `goDir` or above it. */
export function findGoWork(goDir: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const gowork = env.GOWORK;
  if (gowork === "off") return undefined;
  if (gowork !== undefined && gowork !== "") return resolve(goDir, gowork);
  for (let dir = goDir; ; dir = dirname(dir)) {
    const file = join(dir, "go.work");
    if (existsSync(file)) return file;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Whether a path, relative to the `.gitignore`'s folder with `/` separators, is ignored. */
export type Ignore = (rel: string, isDir: boolean) => boolean;

interface IgnoreRule {
  readonly negate: boolean;
  readonly dirOnly: boolean;
  readonly re: RegExp;
}

/** A regular expression for one segment of a `path.Match` or `.gitignore` pattern. */
function patternSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern.charAt(i);
    if (char === "*" && pattern.charAt(i + 1) === "*") {
      const start = i === 0 || pattern.charAt(i - 1) === "/";
      const slash = pattern.charAt(i + 2) === "/";
      if (start && slash) {
        out += "(?:.*/)?";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (char === "[") {
      const close = pattern.indexOf("]", i + 2);
      if (close === -1) out += "\\[";
      else {
        const body = pattern.slice(i + 1, close);
        out += `[${body.startsWith("!") || body.startsWith("^") ? `^${body.slice(1)}` : body}]`;
        i = close;
      }
    } else if (char === "\\" && i + 1 < pattern.length) {
      i++;
      out += pattern.charAt(i).replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    } else out += char.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return out;
}

/**
 * Parses a `.gitignore`: comments, `!` negation, a trailing `/` for folders
 * only, a leading or inner `/` to anchor a pattern to the file's folder, and
 * `*`, `**`, `?` and `[...]`. As in git, nothing under an ignored folder can
 * be brought back.
 */
export function parseGitignore(text: string): Ignore {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, "");
    if (line === "" || line.startsWith("#")) continue;
    const negate = line.startsWith("!");
    if (negate) line = line.slice(1);
    else if (line.startsWith("\\!") || line.startsWith("\\#")) line = line.slice(1);
    const dirOnly = line.endsWith("/");
    if (dirOnly) line = line.replace(/\/+$/, "");
    if (line === "") continue;
    const anchored = line.includes("/");
    if (line.startsWith("/")) line = line.slice(1);
    rules.push({ negate, dirOnly, re: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${patternSource(line)}$`) });
  }
  const test = (path: string, isDir: boolean): boolean => {
    let ignored = false;
    for (const rule of rules) {
      if ((!rule.dirOnly || isDir) && rule.re.test(path)) ignored = !rule.negate;
    }
    return ignored;
  };
  return (rel, isDir) => {
    if (rules.length === 0) return false;
    const segments = rel.split("/").filter((segment) => segment !== "" && segment !== ".");
    for (let k = 1; k <= segments.length; k++) {
      const last = k === segments.length;
      if (test(segments.slice(0, k).join("/"), last ? isDir : true)) return true;
    }
    return false;
  };
}

/** The rules of the `.gitignore` in `dir`, ignoring nothing when there is none. */
export function readGitignore(dir: string): Ignore {
  try {
    return parseGitignore(readFileSync(join(dir, ".gitignore"), "utf8"));
  } catch {
    return () => false;
  }
}

/** Folders skipped for `go.watch` and `//go:embed`, whatever `.gitignore` says. The `.go` files of a package in one still count. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", ".gosolid", "dist"]);

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
};

/** Whether `path` is a folder itself, not a symlink to one. */
const isRealDir = (path: string): boolean => {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
};

/**
 * `base` and the folders under it, `depth` levels down, leaving out those
 * `keep` rejects and everything under them. Symlinks are never followed, so
 * a symlink loop can't make the walk spin or fail with ELOOP.
 */
export function expandDirs(base: string, depth: number, keep: (dir: string) => boolean = () => true): string[] {
  const out: string[] = [];
  const visit = (dir: string, left: number): void => {
    out.push(dir);
    if (left <= 0) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // readdir doesn't follow symlinks, so a symlink to a folder isn't a directory here.
      if (!entry.isDirectory()) continue;
      const child = join(dir, entry.name);
      if (keep(child)) visit(child, left - 1);
    }
  };
  if (isDirectory(base)) visit(base, depth);
  return out;
}

const globChars = /[*?[]/;

interface EmbedMatcher {
  readonly base: string;
  readonly matches: (file: string) => boolean;
  /** Whether files under `dir` may be embedded. */
  readonly wants: (dir: string) => boolean;
}

/**
 * Which files a `//go:embed` pattern of the package in `pkgDir` covers: those
 * it names and, for a folder it names, the files under it, apart from those
 * starting with `.` or `_` unless the pattern starts with `all:`.
 */
export function embedMatcher(pkgDir: string, pattern: string): EmbedMatcher {
  const all = pattern.startsWith("all:");
  const segments = (all ? pattern.slice(4) : pattern).split("/").filter((segment) => segment !== "" && segment !== ".");
  const res = segments.map((segment) => new RegExp(`^${patternSource(segment)}$`));
  const firstGlob = segments.findIndex((segment) => globChars.test(segment));
  const visible = (rest: readonly string[]): boolean => all || rest.every((part) => !part.startsWith(".") && !part.startsWith("_"));
  // How a path relative to pkgDir fares: "match" when the pattern names it or a folder above it, "prefix" when it may lead to a match.
  const check = (path: string): "match" | "prefix" | undefined => {
    if (!inside(pkgDir, path)) return undefined;
    const parts = toSlashes(relative(pkgDir, path)).split("/").filter((part) => part !== "");
    for (const [k, part] of parts.entries()) {
      if (k >= res.length) return undefined;
      if (res[k]?.test(part) !== true) return undefined;
      if (k === res.length - 1) return visible(parts.slice(k + 1)) ? "match" : undefined;
    }
    return "prefix";
  };
  return {
    base: join(pkgDir, ...segments.slice(0, firstGlob === -1 ? segments.length : firstGlob)),
    matches: (file) => check(file) === "match",
    wants: (dir) => check(dir) !== undefined,
  };
}

/** The non-recursive folders and file test the dev server watches the Go server's sources with. */
export interface GoWatchPlan {
  /** The folders to watch, each without its subfolders. */
  readonly dirs: readonly string[];
  /** Folders whose new subfolders call for a fresh plan: the bases of `go.watch` globs and `//go:embed` patterns. */
  readonly scopes: readonly string[];
  /** Whether a change to `file` (absolute) should rebuild. */
  readonly matches: (file: string) => boolean;
}

/** Settings for `goWatchPlan`. */
export interface GoWatchPlanOptions {
  /** The Go module folder, absolute. */
  readonly goDir: string;
  /** The `go.watch` globs and folders, relative to `goDir`. */
  readonly watch: readonly string[];
  /** The codegen output, never a reason to rebuild. */
  readonly genOut?: string | undefined;
  /** What `go list -deps` reported, or undefined before it has, in which case only `goDir` itself is watched. */
  readonly packages?: readonly GoListPackage[] | undefined;
  /** The `go.work` in use. */
  readonly goWork?: string | undefined;
  /** The `.gitignore` rules of `goDir`, for `go.watch`. */
  readonly ignore?: Ignore;
}

/**
 * Works out what to watch from the package graph: the folder of every local
 * package, without subfolders, for its `.go` files, the `go.mod` and `go.sum`
 * of each local module, `go.work` and `go.work.sum`, the files `//go:embed`
 * covers, and the `go.watch` globs, expanded without following symlinks and
 * leaving out what `.gitignore` ignores.
 */
export function goWatchPlan(options: GoWatchPlanOptions): GoWatchPlan {
  const { goDir, genOut } = options;
  const ignore = options.ignore ?? (() => false);
  const pkgDirs = new Set<string>();
  const moduleDirs = new Set<string>([goDir]);
  const embedFiles = new Set<string>();
  const embeds: EmbedMatcher[] = [];
  const dirs = new Set<string>([goDir]);
  const scopes = new Set<string>();

  if (options.packages === undefined) pkgDirs.add(goDir);
  for (const pkg of options.packages ?? []) {
    if (!isLocalPackage(pkg, goDir) || pkg.Dir === undefined) continue;
    const dir = pkg.Dir;
    pkgDirs.add(dir);
    const root = pkg.Module?.Replace?.Dir ?? pkg.Module?.Dir;
    if (root !== undefined && root !== "") moduleDirs.add(root);
    for (const file of pkg.EmbedFiles ?? []) {
      const path = resolve(dir, file);
      embedFiles.add(path);
      dirs.add(dirname(path));
    }
    for (const pattern of pkg.EmbedPatterns ?? []) {
      const embed = embedMatcher(dir, pattern);
      embeds.push(embed);
      if (!isDirectory(embed.base)) continue;
      scopes.add(embed.base);
      for (const sub of expandDirs(embed.base, Infinity, embed.wants)) dirs.add(sub);
    }
  }
  for (const dir of [...pkgDirs, ...moduleDirs]) dirs.add(dir);
  const workDir = options.goWork === undefined ? undefined : dirname(options.goWork);
  if (workDir !== undefined) dirs.add(workDir);

  // go.watch: hygiene by IGNORED_DIRS and .gitignore, and symlinks are never followed.
  const skipped = (path: string, isDir: boolean): boolean => {
    if (!inside(goDir, path)) return IGNORED_DIRS.has(basename(isDir ? path : dirname(path)));
    const rel = toSlashes(relative(goDir, path));
    const parts = rel.split("/");
    if ((isDir ? parts : parts.slice(0, -1)).some((part) => IGNORED_DIRS.has(part))) return true;
    return rel !== "" && ignore(rel, isDir);
  };
  const exact = new Set<string>();
  const globs: string[] = [];
  for (const entry of options.watch) {
    const segments = toSlashes(entry).split("/");
    const firstGlob = segments.findIndex((segment) => globChars.test(segment) || segment.includes("{"));
    if (firstGlob === -1) {
      const path = resolve(goDir, entry);
      if (existsSync(path) && !isDirectory(path)) {
        exact.add(path);
        dirs.add(dirname(path));
        continue;
      }
      globs.push(entry);
      scopes.add(path);
      for (const sub of expandDirs(path, Infinity, (dir) => !skipped(dir, true))) dirs.add(sub);
      continue;
    }
    globs.push(entry);
    const base = resolve(goDir, segments.slice(0, firstGlob).join("/"));
    const rest = segments.slice(firstGlob);
    const depth = rest.some((segment) => segment.includes("**")) ? Infinity : rest.length - 1;
    if (depth > 0) scopes.add(base);
    for (const sub of expandDirs(base, depth, (dir) => !skipped(dir, true))) dirs.add(sub);
  }
  const extra = codegenWatch(goDir, globs);

  return {
    dirs: [...dirs],
    scopes: [...scopes],
    matches(file) {
      if (file === genOut) return false;
      const name = basename(file);
      const dir = dirname(file);
      // The package graph comes before IGNORED_DIRS: a package the server imports counts even in a folder named dist.
      // go ignores files starting with . or _, such as an editor's .#main.go.
      if (name.endsWith(".go") && !name.endsWith("_test.go") && !name.startsWith(".") && !name.startsWith("_") && pkgDirs.has(dir)) return true;
      if ((name === "go.mod" || name === "go.sum") && moduleDirs.has(dir)) return true;
      if (inside(goDir, file) && toSlashes(relative(goDir, dir)).split("/").some((part) => IGNORED_DIRS.has(part))) return false;
      if ((name === "go.work" || name === "go.work.sum") && (dir === workDir || dir === goDir)) return true;
      if (embedFiles.has(file) || embeds.some((embed) => embed.matches(file))) return true;
      if (exact.has(file)) return true;
      return globs.length > 0 && extra.matches(file) && !skipped(file, false);
    },
  };
}

/** A folder being watched. */
export interface DirWatcher {
  readonly close: () => void;
}

/** Watches one folder without its subfolders, calling `onChange` with the absolute path of what changed in it. */
export type WatchDir = (dir: string, onChange: (file: string) => void, onError: () => void) => DirWatcher;

/** `WatchDir` on Node's `fs.watch`, which doesn't keep the process alive. */
export const nodeWatchDir: WatchDir = (dir, onChange, onError) => {
  const watcher = fsWatch(dir, { persistent: false }, (_event, name) => {
    if (name !== null) onChange(join(dir, name));
  });
  watcher.on("error", onError);
  return watcher;
};

/** Settings for `createGoWatcher`. */
export interface GoWatcherOptions {
  /** The Go module folder, absolute. Commands run here. */
  readonly goDir: string;
  /** The packages to list, as `go list` targets. */
  readonly pkgs: readonly string[];
  /** The `-tags` flag the dev server builds with, so `go list` sees the same files. */
  readonly tagsFlag: string;
  /** The `go.watch` globs and folders. */
  readonly watch: readonly string[];
  readonly genOut?: string | undefined;
  /** Runs `go list`, capturing its output. */
  readonly run: (cmd: { readonly command: string; readonly args: readonly string[]; readonly cwd: string }) => Promise<{ readonly code: number; readonly output: string }>;
  /** Hears a change that should rebuild. */
  readonly onChange: (file: string) => void;
  /** Watches a folder. Defaults to `fs.watch`. */
  readonly watchDir?: WatchDir;
  /** The environment `GOWORK` is read from. */
  readonly env?: NodeJS.ProcessEnv;
}

/** What `createGoWatcher` returns. */
export interface GoWatcher {
  /** Whether a change to `file` (absolute) should rebuild, by the current plan. */
  readonly matches: (file: string) => boolean;
  /** The folders being watched. */
  readonly dirs: () => readonly string[];
  /** Runs `go list` again and watches what it now reports. Calls during a refresh collapse into one more after it. */
  readonly refresh: () => Promise<void>;
  /** Stops watching. */
  readonly close: () => void;
}

/**
 * Watches the Go server's real inputs, as `go list -deps` reports them,
 * each folder on its own rather than the whole module tree. It starts with
 * `goDir` alone, and `refresh` lists the packages again, so a new import is
 * picked up. When `go list` fails the last plan stays.
 */
export function createGoWatcher(options: GoWatcherOptions): GoWatcher {
  const { goDir } = options;
  const watchDir = options.watchDir ?? nodeWatchDir;
  const watchers = new Map<string, DirWatcher>();
  let packages: readonly GoListPackage[] | undefined;
  let closed = false;
  let current: Promise<void> | undefined;
  let next: Promise<void> | undefined;

  const plan = (): GoWatchPlan =>
    goWatchPlan({ goDir, watch: options.watch, genOut: options.genOut, packages, goWork: findGoWork(goDir, options.env), ignore: readGitignore(goDir) });
  let active = plan();

  function drop(dir: string): void {
    watchers.get(dir)?.close();
    watchers.delete(dir);
  }

  function onEvent(file: string): void {
    if (closed) return;
    if (active.matches(file)) {
      options.onChange(file);
      return;
    }
    // A new folder under a go.watch glob or an embedded folder needs watching too.
    if (!watchers.has(file) && active.scopes.some((scope) => inside(scope, file)) && isRealDir(file)) apply(plan());
  }

  function apply(fresh: GoWatchPlan): void {
    active = fresh;
    const wanted = new Set(fresh.dirs);
    for (const dir of watchers.keys()) if (!wanted.has(dir)) drop(dir);
    for (const dir of wanted) {
      if (watchers.has(dir)) continue;
      try {
        watchers.set(
          dir,
          watchDir(dir, onEvent, () => drop(dir)),
        );
      } catch {
        // A folder that's gone or can't be watched; the next refresh tries again.
      }
    }
  }

  apply(active);

  const load = async (): Promise<void> => {
    try {
      const result = await options.run({ command: "go", args: goListArgs(options.tagsFlag, options.pkgs), cwd: goDir });
      const listed = parseGoList(result.output);
      if (listed.length > 0) packages = listed;
    } catch {
      // Without go, the last plan stays; the build reports the problem.
    }
    if (!closed) apply(plan());
  };

  const refresh = (): Promise<void> => {
    if (closed) return Promise.resolve();
    if (current === undefined) {
      current = load().finally(() => {
        current = undefined;
      });
      return current;
    }
    next ??= current.then(() => {
      next = undefined;
      return refresh();
    });
    return next;
  };

  return {
    matches: (file) => active.matches(file),
    dirs: () => [...watchers.keys()],
    refresh,
    close() {
      closed = true;
      for (const dir of watchers.keys()) drop(dir);
    },
  };
}
