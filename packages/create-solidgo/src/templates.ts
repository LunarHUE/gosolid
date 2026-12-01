// Builds a new app's files in memory: the template from templates/, renamed
// for the app, reshaped for --no-src and the package manager, then changed by
// each add-on. Nothing here touches the target folder, so the tests check
// the exact output.
import { posix } from "node:path";
import { loadTemplate, versions, type Versions } from "./files.js";

export { versions, type Versions } from "./files.js";

/** The Go module SolidGo's SDK lives in. */
export const goModule = "github.com/lunarhue/solidgo/go";

/** `base` is one app. `monorepo` is the app in apps/web plus a shared UI package in packages/ui. */
export type TemplateShape = "base" | "monorepo";
export const templateShapes: readonly TemplateShape[] = ["base", "monorepo"];

export type PackageManager = "bun" | "pnpm" | "npm";
export const packageManagers: readonly PackageManager[] = ["bun", "pnpm", "npm"];

/** Where things are in a new app, by path relative to its folder. Add-ons edit files through it. */
export interface TargetLayout {
  /** The Go and Vite app: "." or "apps/web". */
  readonly appDir: string;
  /** Where shared components go: "src/components" ("components" without src/) or "packages/ui/src". */
  readonly uiDir: string;
  readonly appPackageJson: string;
  readonly uiPackageJson: string;
  readonly viteConfig: string;
  /** The component both entries render: app.tsx. */
  readonly appEntry: string;
  /** Where a stylesheet for every page goes: app.css beside app.tsx. */
  readonly cssEntry: string;
}

/** The layout of a template, with or without the src/ folder. */
export function layoutFor(template: TemplateShape, srcDir: boolean): TargetLayout {
  const src = srcDir ? "src/" : "";
  if (template === "base") {
    return {
      appDir: ".",
      uiDir: `${src}components`,
      appPackageJson: "package.json",
      uiPackageJson: "package.json",
      viteConfig: "vite.config.ts",
      appEntry: `${src}app.tsx`,
      cssEntry: `${src}app.css`,
    };
  }
  return {
    appDir: "apps/web",
    uiDir: "packages/ui/src",
    appPackageJson: "apps/web/package.json",
    uiPackageJson: "packages/ui/package.json",
    viteConfig: "apps/web/vite.config.ts",
    appEntry: `apps/web/${src}app.tsx`,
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
  /** Version ranges for the packages an add-on installs. */
  readonly versions: Versions;
}

/** An optional feature that changes a new app's files. */
export interface Addon {
  /** What the prompt shows. */
  readonly label: string;
  readonly hint?: string;
  apply(ctx: AddonContext): void;
}

/** Reads a file the template or an earlier step wrote. */
export function fileOf(files: ReadonlyMap<string, string>, path: string): string {
  const content = files.get(path);
  if (content === undefined) throw new Error(`create-solidgo: the app has no ${path}`);
  return content;
}

/** Replaces `from` in a file, and fails if it isn't there, so a template change can't silently skip an edit. */
export function replaceIn(files: Map<string, string>, path: string, from: string, to: string): void {
  const content = fileOf(files, path);
  if (!content.includes(from)) throw new Error(`create-solidgo: ${path} has no ${JSON.stringify(from)}`);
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
 * app.css, which app.tsx imports so every page gets it. In a monorepo,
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
    const cssImport = `./${relative(posix.dirname(layout.appEntry), layout.cssEntry)}`;
    const routerImport = 'import { RouterView } from "@lunarhue/solidgo/router";\n';
    replaceIn(files, layout.appEntry, routerImport, `${routerImport}// Imported for its side effect: Tailwind on every page.\nimport "${cssImport}";\n`);
  },
};

function range(ranges: Versions, name: string): string {
  const value = ranges[name];
  if (value === undefined) throw new Error(`create-solidgo: no version for ${name}`);
  return value;
}

/** The add-ons by the name the command line and the prompt use. */
export const addons = { tailwind } as const satisfies Record<string, Addon>;
export type AddonName = keyof typeof addons;
export const addonNames: readonly AddonName[] = Object.keys(addons).filter((name): name is AddonName => name in addons);

/** What a new app is made from. */
export interface TemplateOptions {
  /** The app's npm name. In a monorepo, its packages are @<name>/web and @<name>/ui. */
  readonly name: string;
  /** The Go module path in go.mod. */
  readonly module: string;
  readonly template: TemplateShape;
  readonly pm: PackageManager;
  /** Keep app.tsx and routes/ in src/. False puts them in the app's folder. */
  readonly srcDir: boolean;
  readonly addons: readonly AddonName[];
}

/** The name every template uses for the app, replaced by the real one. */
const placeholder = "solidgo-app";

/** Every file of a new app, by path relative to its folder. */
export function templateFiles(o: TemplateOptions): Map<string, string> {
  const layout = layoutFor(o.template, o.srcDir);
  const files = new Map([...loadTemplate(o.template)].map(([path, content]) => [path, content.replaceAll(placeholder, o.name)]));
  const goMod = posix.join(layout.appDir, "go.mod");
  files.set(goMod, fileOf(files, goMod).replace(/^module .*$/m, `module ${o.module}`));
  if (!o.srcDir) dropSrc(files, layout);
  // Renaming @solidgo-app/ui can move it out of order.
  editJson(files, layout.appPackageJson, (pkg) => addDependencies(pkg, "dependencies", {}));
  adaptToPackageManager(files, o.template, o.pm, o.name);
  const ctx: AddonContext = { files, layout, pm: o.pm, name: o.name, template: o.template, versions };
  for (const name of o.addons) addons[name].apply(ctx);
  return new Map([...files].toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

/**
 * Moves app.tsx and routes/ from src/ into the app's folder. The Vite plugin
 * finds app.tsx beside the routes folder and writes capabilities.gen.ts there
 * too, so routesDir is the only setting it needs.
 */
function dropSrc(files: Map<string, string>, layout: TargetLayout): void {
  const prefix = layout.appDir === "." ? "" : `${layout.appDir}/`;
  // A copy, since the loop moves entries.
  for (const [path, content] of Array.from(files)) {
    if (!path.startsWith(`${prefix}src/`)) continue;
    const moved = prefix + path.slice(prefix.length + "src/".length);
    if (files.has(moved)) throw new Error(`create-solidgo: both ${path} and ${moved} exist`);
    files.delete(path);
    files.set(moved, content);
  }
  for (const [path, content] of files) {
    files.set(path, content.replaceAll("src/capabilities.gen.ts", "capabilities.gen.ts").replaceAll("src/routes", "routes"));
  }
  replaceIn(files, layout.viteConfig, "solidgo({ ", 'solidgo({ routesDir: "routes", ');
  replaceIn(files, layout.appPackageJson, "solidgo gen &&", "solidgo gen --out capabilities.gen.ts &&");
  // The template's include, which names src/.
  const include = ["*.ts", "*.tsx", "routes", ...(layout.appDir === "." ? [layout.uiDir] : []), ".solidgo/routes.gen.d.ts"];
  replaceIn(files, `${prefix}tsconfig.json`, '"include": ["src", "vite.config.ts", ".solidgo/routes.gen.d.ts"]', `"include": ${JSON.stringify(include).replaceAll(",", ", ")}`);
}

/** The command that runs a package.json script. */
export const runCommand = (pm: PackageManager): string => `${pm} run`;

/**
 * Fits the app to its package manager. Every template is written for Bun.
 * pnpm reads workspaces from pnpm-workspace.yaml, and npm has no
 * `workspace:` protocol, so it links a workspace package by its plain range.
 */
function adaptToPackageManager(files: Map<string, string>, template: TemplateShape, pm: PackageManager, name: string): void {
  for (const [path, content] of files) {
    if (path.endsWith(".md")) files.set(path, content.replaceAll("bun install", `${pm} install`).replaceAll("bun run ", `${runCommand(pm)} `));
  }
  if (template !== "monorepo") return;
  const web = `@${name}/web`;
  const scripts: Record<PackageManager, Record<string, string>> = {
    bun: {
      dev: `bun run --filter ${web} dev`,
      build: `bun run --filter ${web} build`,
      start: `bun run --filter ${web} start`,
      typecheck: "bun run --filter '*' typecheck",
    },
    pnpm: {
      dev: `pnpm --filter ${web} dev`,
      build: `pnpm --filter ${web} build`,
      start: `pnpm --filter ${web} start`,
      typecheck: "pnpm -r typecheck",
    },
    npm: {
      dev: `npm run dev -w ${web}`,
      build: `npm run build -w ${web}`,
      start: `npm run start -w ${web}`,
      typecheck: "npm run typecheck --workspaces --if-present",
    },
  };
  editJson(files, "package.json", (pkg) => {
    pkg.scripts = scripts[pm];
    if (pm === "pnpm") delete pkg.workspaces;
  });
  if (pm === "pnpm") files.set("pnpm-workspace.yaml", 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  if (pm === "npm") {
    editJson(files, "apps/web/package.json", (pkg) => {
      const deps = pkg.dependencies ?? {};
      for (const [dep, spec] of Object.entries(deps)) if (spec === "workspace:*") deps[dep] = "*";
    });
  }
}
