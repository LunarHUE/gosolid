// Writes dist/templates/ from templates/: each template prepared the way
// src/files.ts does it from source, with .gitignore renamed so npm keeps it,
// and versions.json with the ranges the add-ons read. Runs after tsdown,
// which empties dist/.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packedGitignore, prepareFile, readTree, workspaceVersions } from "../src/files.js";

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(pkg, "templates");
const out = join(pkg, "dist", "templates");
const versions = workspaceVersions();

rmSync(out, { recursive: true, force: true });
let count = 0;
for (const shape of readdirSync(source)) {
  for (const [path, content] of readTree(join(source, shape))) {
    const prepared = prepareFile(path, content, versions);
    if (prepared.includes("catalog:")) throw new Error(`${shape}/${path}: catalog: left after preparing`);
    const target = join(out, shape, path.endsWith("/.gitignore") || path === ".gitignore" ? `${path.slice(0, -".gitignore".length)}${packedGitignore}` : path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, prepared);
    count += 1;
  }
}
writeFileSync(join(out, "versions.json"), `${JSON.stringify(versions, null, 2)}\n`);
console.log(`templates: wrote ${count} files to dist/templates`);
