// Reads the templates/, topologies/ and addons/ folders and turns their files
// from workspace members into files a new app can install. The build runs the
// same steps to write dist/templates/, dist/topologies/ and dist/addons/, so
// the published package and the tests read the same output.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Version ranges by package name, for the dependencies a new app gets. */
export type Versions = Readonly<Record<string, string>>;

/**
 * The third-party packages a template or an add-on depends on. Their ranges
 * come from the workspace catalog, so a new app gets what the repo tests with.
 */
export const pinnedPackages = [
  "@solidjs/vite-plugin",
  "@solidjs/web",
  "@tailwindcss/vite",
  "solid-js",
  "tailwindcss",
  "typescript",
  "vite",
] as const;

/** Our packages, released together with this one, so at its version. */
const ownPackages = ["@lunarhue/gosolid", "@lunarhue/gosolid-vite"] as const;

/** The ranges a new app depends on, from the workspace catalog and this package's version. */
export function versionsFrom(catalog: Readonly<Record<string, string>>, own: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ownPackages) out[name] = `^${own}`;
  for (const name of pinnedPackages) {
    const version = catalog[name];
    if (version === undefined) throw new Error(`the workspace catalog has no ${name}`);
    out[name] = `^${version}`;
  }
  return out;
}

const readJson = (url: URL): unknown => JSON.parse(readFileSync(url, "utf8"));

/**
 * The folders of files a new app is made from: whole apps in templates/,
 * files a server topology swaps in under topologies/<topology>/<template>/,
 * and the files of the add-ons that add any under addons/<name>/.
 */
export const fileKinds = ["templates", "topologies", "addons"] as const;
export type FileKind = (typeof fileKinds)[number];

// The build writes dist/templates/ and its siblings next to dist/index.js.
// From src/, they are one folder up and still need preparing.
const builtRoot = new URL("./templates/", import.meta.url);
const built = existsSync(builtRoot);
const rootOf = (kind: FileKind): URL => new URL(built ? `./${kind}/` : `../${kind}/`, import.meta.url);

/** Reads the workspace's versions: the root catalog and this package's own version. */
export function workspaceVersions(): Record<string, string> {
  // Both files are package.json files.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const root = readJson(new URL("../../../package.json", import.meta.url)) as { workspaces?: { catalog?: Record<string, string> } };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const own = readJson(new URL("../package.json", import.meta.url)) as { version: string };
  return versionsFrom(root.workspaces?.catalog ?? {}, own.version);
}

/** The version ranges a new app depends on. */
export const versions: Versions = built
  ? // The build writes this file from the same function.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    (readJson(new URL("versions.json", builtRoot)) as Versions)
  : workspaceVersions();

// Folders a template's checkout grows that a new app doesn't start with.
const skippedDirs = new Set(["node_modules", ".gosolid", "bin"]);

/** Whether a template file, by path relative to the template, is left out of a new app. */
export function skipped(path: string): boolean {
  const parts = path.split("/");
  const base = parts.at(-1) ?? "";
  if (parts.some((part) => skippedDirs.has(part))) return true;
  // `go get` writes go.sum for the release the app installs.
  if (base === "go.sum") return true;
  if (base.endsWith(".tsbuildinfo") || base === "capabilities.gen.ts" || base.endsWith(".d.client.ts")) return true;
  // dist/ holds a build. Only the .gitkeep files that let go:embed compile stay.
  return parts.slice(0, -1).includes("dist") && base !== ".gitkeep";
}

/** Every file under `dir` that `skipped` keeps, by path relative to it, read as UTF-8. */
export function readTree(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (rel: string): void => {
    for (const entry of readdirSync(rel === "" ? dir : `${dir}/${rel}`, { withFileTypes: true })) {
      const path = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!skippedDirs.has(entry.name)) walk(path);
      } else if (entry.isFile() && !skipped(path)) {
        files.set(path, readFileSync(`${dir}/${path}`, "utf8"));
      }
    }
  };
  walk("");
  return new Map([...files].toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * Turns one template file into what a new app gets. In package.json,
 * `workspace:*` on our packages and every `catalog:` become version ranges.
 * go.mod loses its requirements and the replace that points at this repo's
 * go/, since `go get` adds the ones of the release it installs. And
 * tsconfig.json loses the condition that resolves our packages to source.
 */
export function prepareFile(path: string, content: string, ranges: Versions): string {
  switch (basename(path)) {
    case "package.json":
      return content.replace(/"([^"]+)": "(workspace:\*|catalog:)"/g, (match, name: string, spec: string) => {
        if (spec === "workspace:*" && !name.startsWith("@lunarhue/")) return match;
        const range = ranges[name];
        if (range === undefined) throw new Error(`${path}: no version for ${name}`);
        return `"${name}": "${range}"`;
      });
    case "go.mod":
      return `${content
        .replace(/^require \([^)]*\)\n/gm, "")
        .replace(/^(require|replace) github\.com\/lunarhue\/gosolid\/go\b.*\n/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trimEnd()}\n`;
    case "tsconfig.json":
      return content.replace(/^\s*"customConditions": .*\n/m, "");
    default:
      return content;
  }
}

/** npm drops .gitignore from a tarball, so the build writes it under this name. */
export const packedGitignore = "_gitignore";

/**
 * Every file under `<kind>/<name>/`, prepared, by path relative to that
 * folder. `name` may have slashes, as in `split-api/monorepo`.
 */
export function loadFiles(kind: FileKind, name: string): Map<string, string> {
  const files = readTree(fileURLToPath(new URL(`${name}/`, rootOf(kind))));
  if (built) {
    return new Map([...files].map(([path, content]) => [basename(path) === packedGitignore ? `${path.slice(0, -packedGitignore.length)}.gitignore` : path, content]));
  }
  return new Map([...files].map(([path, content]) => [path, prepareFile(path, content, versions)]));
}

/** Every file of a template, prepared, by path relative to the app. */
export const loadTemplate = (shape: string): Map<string, string> => loadFiles("templates", shape);
