// Points the workspace catalog at the newest stable Solid 2.x, for the CI job
// that checks the router against it. Run `bun install` afterwards.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const file = join(import.meta.dirname, "..", "package.json");
let text = readFileSync(file, "utf8");

for (const name of ["solid-js", "@solidjs/web"]) {
  const response = await fetch(`https://registry.npmjs.org/${name}`, { headers: { accept: "application/vnd.npm.install-v1+json" } });
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`);
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("versions" in body) || typeof body.versions !== "object" || body.versions === null) {
    throw new Error(`npm sent no versions of ${name}`);
  }
  const newest = Object.keys(body.versions)
    .filter((version) => /^2\.\d+\.\d+$/.test(version))
    .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (newest === undefined) throw new Error(`npm has no stable 2.x of ${name}`);
  const entry = new RegExp(`("${name}": )"[^"]+"`);
  if (!entry.test(text)) throw new Error(`package.json has no ${name} in its catalog`);
  text = text.replace(entry, `$1"${newest}"`);
  console.log(`${name} ${newest}`);
}

writeFileSync(file, text);
