// Copies the repo-root skills/ and ERRORS.md into this package so they ship
// in the tarball at node_modules/@lunarhue/gosolid/. The repo root keeps the
// only tracked copy; these are gitignored here.
import { cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));
const root = join(pkg, "..", "..");

for (const name of ["skills", "ERRORS.md"]) {
  rmSync(join(pkg, name), { recursive: true, force: true });
  cpSync(join(root, name), join(pkg, name), { recursive: true });
}
console.log("copied skills/ and ERRORS.md into packages/router");
