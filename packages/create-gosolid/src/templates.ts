// Builds a new app's files in memory: the template from templates/, renamed
// for the app, reshaped for its server topology, --no-src and the package
// manager, then changed by each add-on. Nothing here touches the target
// folder, so the tests check the exact output.
import { posix } from "node:path";
import { loadFiles, loadTemplate, versions, type Versions } from "./files.js";

export { versions, type Versions } from "./files.js";

/** The Go module GoSolid's SDK lives in. */
export const goModule = "github.com/lunarhue/gosolid/go";

/** `base` is one app. `monorepo` is apps/web and apps/api plus a shared UI package in packages/ui. */
export type TemplateShape = "base" | "monorepo";
export const templateShapes: readonly TemplateShape[] = ["base", "monorepo"];

/**
 * How the Go servers are laid out. `all-in-one` serves the pages and any API
 * from one binary on one port. `split-api` has the GoSolid web server read
 * its data from a separate API over HTTP, at API_URL: one you already run
 * (base), or the standalone apps/api (monorepo).
 */
export type Topology = "all-in-one" | "split-api";
export const topologies: readonly Topology[] = ["all-in-one", "split-api"];

export type PackageManager = "bun" | "pnpm" | "npm";
export const packageManagers: readonly PackageManager[] = ["bun", "pnpm", "npm"];

/** Where things are in a new app, by path relative to its folder. Add-ons edit files through it. */
export interface TargetLayout {
  /** The Vite app and its Go package: "." or "apps/web". */
  readonly appDir: string;
  /** The Go module's go.mod. A monorepo has one go.mod at its root. */
  readonly goMod: string;
  /**
   * The Go API's package main: "apps/api" in a monorepo. With `all-in-one`
   * it serves the web UI too. Undefined in `base`, which has no API of its
   * own.
   */
  readonly apiDir?: string | undefined;
  /** Whether apiDir is its own server, run beside the web server: `split-api` in a monorepo. */
  readonly standaloneApi: boolean;
  /** Where shared components go: "src/components" ("components" without src/) or "packages/ui/src". */
  readonly uiDir: string;
  readonly appPackageJson: string;
  readonly uiPackageJson: string;
  readonly viteConfig: string;
  /** The root layout, which wraps every page: routes/layout.tsx. */
  readonly rootLayout: string;
  /** Where a stylesheet for every page goes: app.css beside the routes folder. */
  readonly cssEntry: string;
}

/** The layout of a template, with or without the src/ folder. */
export function layoutFor(template: TemplateShape, srcDir: boolean, topology: Topology = "all-in-one"): TargetLayout {
  const src = srcDir ? "src/" : "";
  if (template === "base") {
    return {
      appDir: ".",
      goMod: "go.mod",
      standaloneApi: false,
      uiDir: `${src}components`,
      appPackageJson: "package.json",
      uiPackageJson: "package.json",
      viteConfig: "vite.config.ts",
      rootLayout: `${src}routes/layout.tsx`,
      cssEntry: `${src}app.css`,
    };
  }
  return {
    appDir: "apps/web",
    goMod: "go.mod",
    apiDir: "apps/api",
    standaloneApi: topology === "split-api",
    uiDir: "packages/ui/src",
    appPackageJson: "apps/web/package.json",
    uiPackageJson: "packages/ui/package.json",
    viteConfig: "apps/web/vite.config.ts",
    rootLayout: `apps/web/${src}routes/layout.tsx`,
    cssEntry: `apps/web/${src}app.css`,
  };
}

/** What an add-on reads and changes. */
export interface AddonContext {
  /** Every file of the app so far, by path relative to its folder. */
  readonly files: Map<string, string>;
  readonly layout: TargetLayout;
  readonly pm: PackageManager;
  /** The app's npm name. */
  readonly name: string;
  readonly template: TemplateShape;
  readonly topology: Topology;
  /** Version ranges for the packages an add-on installs. */
  readonly versions: Versions;
}

/** An optional feature that changes a new app's files. */
export interface Addon {
  /** What the prompt shows. */
  readonly label: string;
  readonly hint?: string;
  /**
   * Why the add-on can't go in an app of this layout, or undefined when it
   * can. The prompt leaves it out then, and the command line refuses it.
   */
  unsupported?(layout: TargetLayout): string | undefined;
  /** Changes the app. An add-on that brings files copies them from addons/<name>/ with `addonFiles`. */
  apply(ctx: AddonContext): void;
}

/** The files in addons/<name>/, by path relative to that folder. */
export const addonFiles = (name: string): Map<string, string> => loadFiles("addons", name);

/** Reads a file the template or an earlier step wrote. */
export function fileOf(files: ReadonlyMap<string, string>, path: string): string {
  const content = files.get(path);
  if (content === undefined) throw new Error(`create-gosolid: the app has no ${path}`);
  return content;
}

/** Replaces `from` in a file, and fails if it isn't there, so a template change can't silently skip an edit. */
export function replaceIn(files: Map<string, string>, path: string, from: string, to: string): void {
  const content = fileOf(files, path);
  if (!content.includes(from)) throw new Error(`create-gosolid: ${path} has no ${JSON.stringify(from)}`);
  files.set(path, content.replace(from, to));
}

/** A package.json, as far as this package edits one. */
export interface Manifest {
  name?: string;
  workspaces?: string[];
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  [key: string]: unknown;
}

/** Parses a JSON file, lets `edit` change it, and writes it back. */
export function editJson(files: Map<string, string>, path: string, edit: (manifest: Manifest) => void): void {
  // Every file this edits is a package.json or tsconfig.json the template wrote.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const manifest = JSON.parse(fileOf(files, path)) as Manifest;
  edit(manifest);
  files.set(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

/** Adds dependencies to one section of a manifest, keeping it sorted. */
export function addDependencies(manifest: Manifest, section: "dependencies" | "devDependencies", deps: Readonly<Record<string, string>>): void {
  const merged = { ...manifest[section], ...deps };
  manifest[section] = Object.fromEntries(Object.entries(merged).toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

const relative = (from: string, to: string): string => posix.relative(from, to);

/**
 * Tailwind CSS 4 through its Vite plugin. It adds the packages, the plugin and
 * app.css, which the root layout imports so every page gets it. In a monorepo,
 * app.css also scans packages/ui for class names.
 */
export const tailwind: Addon = {
  label: "Tailwind CSS",
  hint: "Tailwind 4 through @tailwindcss/vite",
  apply({ files, layout, template, versions: ranges }) {
    editJson(files, layout.appPackageJson, (pkg) => {
      addDependencies(pkg, "devDependencies", { "@tailwindcss/vite": range(ranges, "@tailwindcss/vite"), tailwindcss: range(ranges, "tailwindcss") });
    });
    replaceIn(files, layout.viteConfig, 'import { defineConfig } from "vite";', 'import tailwindcss from "@tailwindcss/vite";\nimport { defineConfig } from "vite";');
    replaceIn(files, layout.viteConfig, "solid({ ssr: true })]", "solid({ ssr: true }), tailwindcss()]");
    let css = '@import "tailwindcss";\n';
    if (template === "monorepo") {
      // Tailwind skips node_modules, where the app's link to packages/ui is.
      css += `@source "${relative(posix.dirname(layout.cssEntry), layout.uiDir)}";\n`;
    }
    files.set(layout.cssEntry, css);
    const cssImport = relative(posix.dirname(layout.rootLayout), layout.cssEntry);
    const routerImport = 'import { Link } from "@lunarhue/gosolid/router";\n';
    replaceIn(files, layout.rootLayout, routerImport, `${routerImport}// Imported for its side effect: Tailwind on every page.\nimport "${cssImport}";\n`);
  },
};

/**
 * air (github.com/air-verse/air) for the standalone API: it copies .air.toml
 * into apps/api and has the dev script run air there instead of `go run`, so
 * the API rebuilds and restarts when one of its .go files changes. Vite
 * already does that for the web server.
 */
export const air: Addon = {
  label: "air",
  hint: "live reload for the standalone Go API",
  unsupported: (layout) =>
    layout.standaloneApi && layout.apiDir !== undefined ? undefined : "air reloads a standalone Go API: use it with --template monorepo --topology split-api",
  apply({ files, layout }) {
    const apiDir = layout.apiDir;
    if (!layout.standaloneApi || apiDir === undefined) throw new Error("create-gosolid: air needs a standalone API");
    for (const [path, content] of addonFiles("air")) files.set(posix.join(apiDir, path), content);
    editJson(files, "package.json", (pkg) => {
      pkg.scripts = { ...pkg.scripts, "dev:api": `cd ${apiDir} && air` };
    });
    replaceIn(files, ".gitignore", "bin/\n", "bin/\n# air's builds.\ntmp/\n");
    replaceIn(files, "README.md", "runs the API with `go run ./apps/api`", "runs the API with [air](https://github.com/air-verse/air)");
    replaceIn(
      files,
      "README.md",
      "Restart it after changing the API.\n",
      "air rebuilds and restarts the API when one of its `.go` files changes.\nInstall it once with `go install github.com/air-verse/air@latest`.\n",
    );
  },
};

function range(ranges: Versions, name: string): string {
  const value = ranges[name];
  if (value === undefined) throw new Error(`create-gosolid: no version for ${name}`);
  return value;
}

/** The add-ons by the name the command line and the prompt use. */
export const addons = { tailwind, air } as const satisfies Record<string, Addon>;
export type AddonName = keyof typeof addons;
export const addonNames: readonly AddonName[] = Object.keys(addons).filter((name): name is AddonName => name in addons);

/** What a new app is made from. */
export interface TemplateOptions {
  /** The app's npm name. In a monorepo, its packages are @<name>/web and @<name>/ui. */
  readonly name: string;
  /** The Go module path in go.mod. */
  readonly module: string;
  readonly template: TemplateShape;
  readonly topology: Topology;
  readonly pm: PackageManager;
  /** Keep routes/ in src/. False puts it in the app's folder. */
  readonly srcDir: boolean;
  readonly addons: readonly AddonName[];
}

/** The name every template uses for the app, replaced by the real one. */
const placeholder = "gosolid-app";

/** Every file of a new app, by path relative to its folder. */
export function templateFiles(o: TemplateOptions): Map<string, string> {
  const layout = layoutFor(o.template, o.srcDir, o.topology);
  for (const name of o.addons) {
    const why = addons[name].unsupported?.(layout);
    if (why !== undefined) throw new Error(`create-gosolid: ${why}`);
  }
  const files = loadTemplate(o.template);
  if (o.topology === "split-api") splitApi(files, o.template);
  for (const [path, content] of files) {
    // Go imports packages of the module by its path, which --module may change.
    const named = path.endsWith(".go") ? content.replaceAll(`"${placeholder}/`, `"${o.module}/`) : content;
    files.set(path, named.replaceAll(placeholder, o.name));
  }
  files.set(layout.goMod, fileOf(files, layout.goMod).replace(/^module .*$/m, `module ${o.module}`));
  if (!o.srcDir) dropSrc(files, layout);
  // Renaming @gosolid-app/ui can move it out of order.
  editJson(files, layout.appPackageJson, (pkg) => addDependencies(pkg, "dependencies", {}));
  adaptToPackageManager(files, o.template, o.topology, o.pm, o.name);
  const ctx: AddonContext = { files, layout, pm: o.pm, name: o.name, template: o.template, topology: o.topology, versions };
  for (const name of o.addons) addons[name].apply(ctx);
  return new Map([...files].toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Reshapes an all-in-one template into split-api. The files that differ come
 * from topologies/split-api/<template>/ and replace or join the template's.
 * In base, app.go gains an HTTP client for the API at API_URL. In a
 * monorepo, apps/api becomes a server of its own with no GoSolid imports,
 * and apps/web becomes package main: a web server whose backend calls the
 * API over HTTP.
 */
function splitApi(files: Map<string, string>, template: TemplateShape): void {
  for (const [path, content] of loadFiles("topologies", `split-api/${template}`)) files.set(path, content);
  if (template === "base") {
    replaceIn(
      files,
      "README.md",
      "- `app.go` registers the Go loaders pages read with `call()`.\n",
      "- `app.go` registers the Go loaders pages read with `call()`. Its `apiClient`\n  calls your API at `API_URL` (default `http://127.0.0.1:8081`), and the\n  `api.status` loader shows how a page reads from it.\n",
    );
    return;
  }
  for (const [path, content] of files) {
    if (path.startsWith("apps/web/") && path.endsWith(".go")) files.set(path, content.replace(/^package webui$/m, "package main"));
  }
  replaceIn(files, "apps/web/web.go", "// Package webui is the GoSolid web UI: the Vite build embedded in the\n// binary and the loaders its pages call. New wires it to a Backend.\n", "");
  replaceIn(files, "apps/web/vite.config.ts", 'pkg: "./apps/api", gen: { pkg: "./apps/web" }, ', 'pkg: "./apps/web", ');
  replaceIn(
    files,
    "apps/web/vite.config.ts",
    "// on this folder's Go package, builds and starts the server in ../api on\n// :8080,",
    "// on this folder's Go package, builds and starts it as the web server on\n// :8080,",
  );
}

/**
 * Moves routes/ from src/ into the app's folder, so routesDir is the only
 * setting the Vite plugin needs, and --routes the only one its CLI needs.
 * Generated types live in .gosolid/ either way.
 */
function dropSrc(files: Map<string, string>, layout: TargetLayout): void {
  const prefix = layout.appDir === "." ? "" : `${layout.appDir}/`;
  // A copy, since the loop moves entries.
  for (const [path, content] of Array.from(files)) {
    if (!path.startsWith(`${prefix}src/`)) continue;
    const moved = prefix + path.slice(prefix.length + "src/".length);
    if (files.has(moved)) throw new Error(`create-gosolid: both ${path} and ${moved} exist`);
    files.delete(path);
    files.set(moved, content);
  }
  for (const [path, content] of files) {
    files.set(path, content.replaceAll("src/routes", "routes"));
  }
  replaceIn(files, layout.viteConfig, "gosolid({ ", 'gosolid({ routesDir: "routes", ');
  // The CLI doesn't read vite.config.ts, so it needs the folder too.
  replaceIn(files, layout.appPackageJson, "gosolid-vite types", "gosolid-vite types --routes routes");
  // The template's include, which names src/.
  const include = ["*.ts", "*.tsx", "routes", ...(layout.appDir === "." ? [layout.uiDir] : []), ".gosolid/*.d.ts"];
  replaceIn(files, `${prefix}tsconfig.json`, '"include": ["src", "vite.config.ts", ".gosolid/*.d.ts"]', `"include": ${JSON.stringify(include).replaceAll(",", ", ")}`);
}

/** The command that runs a package.json script. */
export const runCommand = (pm: PackageManager): string => `${pm} run`;

/**
 * Fits the app to its package manager. Every template is written for Bun.
 * pnpm reads workspaces from pnpm-workspace.yaml, and npm has no
 * `workspace:` protocol, so it links a workspace package by its plain range.
 * A monorepo's root scripts run apps/web's through the package manager and
 * build the Go binaries from the root, where go.mod is.
 */
function adaptToPackageManager(files: Map<string, string>, template: TemplateShape, topology: Topology, pm: PackageManager, name: string): void {
  for (const [path, content] of files) {
    if (path.endsWith(".md")) files.set(path, content.replaceAll("bun install", `${pm} install`).replaceAll("bun run ", `${runCommand(pm)} `));
  }
  if (template !== "monorepo") return;
  editJson(files, "package.json", (pkg) => {
    pkg.scripts = monorepoScripts(pm, topology, `@${name}/web`);
    if (pm === "pnpm") delete pkg.workspaces;
  });
  if (pm === "pnpm") files.set("pnpm-workspace.yaml", 'packages:\n  - "apps/web"\n  - "packages/*"\n');
  if (pm === "npm") {
    editJson(files, "apps/web/package.json", (pkg) => {
      const deps = pkg.dependencies ?? {};
      for (const [dep, spec] of Object.entries(deps)) if (spec === "workspace:*") deps[dep] = "*";
    });
  }
}

/** The command that runs a script of one workspace package. */
function inWorkspace(pm: PackageManager, workspace: string, script: string): string {
  if (pm === "bun") return `bun run --filter ${workspace} ${script}`;
  if (pm === "pnpm") return `pnpm --filter ${workspace} ${script}`;
  return `npm run ${script} -w ${workspace}`;
}

/**
 * The command that runs the root scripts `<prefix>:api` and `<prefix>:web`
 * side by side until one exits or the person presses Ctrl-C. npm can't run
 * scripts in parallel, so a shell runs one in the background and stops both
 * on the way out.
 */
function inParallel(pm: PackageManager, prefix: string): string {
  if (pm === "bun") return `bun run --parallel ${prefix}:api ${prefix}:web`;
  if (pm === "pnpm") return `pnpm run "/^${prefix}:/"`;
  return `trap 'trap - INT TERM EXIT; kill 0' INT TERM EXIT; npm run ${prefix}:api & npm run ${prefix}:web`;
}

/** The root package.json scripts of a monorepo. */
export function monorepoScripts(pm: PackageManager, topology: Topology, web: string): Record<string, string> {
  const typecheck = { bun: "bun run --filter '*' typecheck", pnpm: "pnpm -r typecheck", npm: "npm run typecheck --workspaces --if-present" }[pm];
  if (topology === "all-in-one") {
    return {
      dev: inWorkspace(pm, web, "dev"),
      build: `${inWorkspace(pm, web, "build")} && go build -o bin/server ./apps/api`,
      start: "./bin/server",
      typecheck,
    };
  }
  return {
    dev: inParallel(pm, "dev"),
    "dev:api": "go run ./apps/api",
    "dev:web": inWorkspace(pm, web, "dev"),
    build: `${inWorkspace(pm, web, "build")} && go build -o bin/web ./apps/web && go build -o bin/api ./apps/api`,
    start: inParallel(pm, "start"),
    "start:api": "./bin/api",
    "start:web": "./bin/web",
    typecheck,
  };
}
