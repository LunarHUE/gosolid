// Writes dist/templates/, dist/topologies/ and dist/addons/ from the folders
// of the same names: each file prepared the way src/files.ts does it from
// source, with .gitignore renamed so npm keeps it, and versions.json with the
// ranges the add-ons read. Runs after tsdown, which empties dist/. It also
// links the gosolid-vite command the templates' typecheck scripts run.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fileKinds, packedGitignore, prepareFile, readTree, workspaceVersions } from "../src/files.js";
import { linkGosolidVite } from "./link-bin.js";

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));
const versions = workspaceVersions();

let count = 0;
for (const kind of fileKinds) {
  const source = join(pkg, kind);
  const out = join(pkg, "dist", kind);
  rmSync(out, { recursive: true, force: true });
  for (const [path, content] of readTree(source)) {
    const prepared = prepareFile(path, content, versions);
    if (prepared.includes("catalog:")) throw new Error(`${kind}/${path}: catalog: left after preparing`);
    const target = join(out, path.endsWith("/.gitignore") || path === ".gitignore" ? `${path.slice(0, -".gitignore".length)}${packedGitignore}` : path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, prepared);
    count += 1;
  }
}
writeFileSync(join(pkg, "dist", "templates", "versions.json"), `${JSON.stringify(versions, null, 2)}\n`);
// So `bun run typecheck` works in the templates themselves, as CI runs it.
for (const app of ["base", "monorepo/apps/web"]) linkGosolidVite(join(pkg, "templates", app));
console.log(`templates: wrote ${count} files to dist/${fileKinds.join(", dist/")}`);
