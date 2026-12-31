// Creates apps with the built CLI and builds them the way a new user would:
// install, `typecheck` before anything is generated, `build` (gosolid gen,
// vite build, go build), `typecheck` again on the build's output, then go vet
// and go test, which runs ssr_test.go against the build. The apps install
// @lunarhue/gosolid and @lunarhue/gosolid-vite from tarballs of this
// checkout, and go.mod points at its go/ folder, so the check runs before a
// release. Needs Go, Bun and the network for third-party packages.
// scripts/verify-templates.ts checks more combinations, faster and offline.
//
//   bun run build && bun packages/create-gosolid/scripts/smoke.ts
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(dirname(pkg));
const work = mkdtempSync(join(tmpdir(), "create-gosolid-smoke-"));

function run(command: string, args: readonly string[], cwd: string): string {
  console.log(`$ (${cwd.replace(work, "<tmp>")}) ${command} ${args.join(" ")}`);
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

// npm pack keeps the workspace: ranges in devDependencies, which an install
// of the tarball ignores.
const packs = join(work, "packs");
mkdirSync(packs);
const tarballs: Record<string, string> = {};
for (const [name, dir] of [
  ["@lunarhue/gosolid", "router"],
  ["@lunarhue/gosolid-vite", "vite"],
] as const) {
  const file = run("npm", ["pack", "--silent", "--pack-destination", packs], join(repo, "packages", dir)).trim().split("\n").at(-1) ?? "";
  tarballs[name] = `file:${join(packs, file)}`;
}

// Every app has one go.mod, at its root.
const apps: readonly (readonly string[])[] = [
  ["base-app"],
  ["split-app", "--topology", "split-api"],
  ["flat-app", "--no-src", "--tailwind"],
  ["mono-app", "--template", "monorepo", "--tailwind"],
  ["mono-split-app", "--template", "monorepo", "--topology", "split-api", "--air"],
];

try {
  for (const args of apps) {
    const name = args[0] ?? "";
    run("node", [join(pkg, "dist/cli.js"), ...args, "--pm", "bun", "--yes"], work);
    const root = join(work, name);
    const manifests = [".", "apps/web", "packages/ui"].map((dir) => join(root, dir, "package.json")).filter((path) => existsSync(path));
    for (const path of manifests) {
      const text = readFileSync(path, "utf8");
      writeFileSync(path, text.replace(/"(@lunarhue\/gosolid(?:-vite)?)": "[^"]+"/g, (_, dep: string) => `"${dep}": "${tarballs[dep]}"`));
    }
    // The `go get` the CLI prints, at a version the replace serves from go/, so
    // it never looks up a released one. It must leave go.mod and go.sum ready
    // to build, without a go mod tidy.
    run("go", ["mod", "edit", `-replace=github.com/lunarhue/gosolid/go=${join(repo, "go")}`], root);
    run("go", ["get", "github.com/lunarhue/gosolid/go@v0.0.0"], root);
    run("bun", ["install"], root);
    // A clean checkout has no .gosolid/, so typecheck must generate it.
    run("bun", ["run", "typecheck"], root);
    run("bun", ["run", "build"], root);
    run("bun", ["run", "typecheck"], root);
    run("go", ["vet", "./..."], root);
    run("go", ["test", "./..."], root);
    console.log(`ok ${args.join(" ")}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

