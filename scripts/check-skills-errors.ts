// Keeps ERRORS.md, the GSnnn codes in source and skills/*/SKILL.md in step:
//
// - every GSnnn in packages/*/src and go/gosolid (tests excluded) has a
//   `## GSnnn` entry in ERRORS.md with Cause, Fix and an existing Source file;
// - every entry in ERRORS.md is used in source, unless its heading says (removed);
// - every SKILL.md has the frontmatter the agentskills.io spec asks for.
//
// Run from the repo root: bun scripts/check-skills-errors.ts
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const codePattern = /\bGS\d{3}\b/g;
const problems: string[] = [];

function files(dir: string, keep: (path: string) => boolean): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((path) => join(dir, path))
    .filter((path) => keep(path));
}

// Tests (`.test.ts`, `.ssr.test.tsx`, `.test-d.ts`) and fixtures quote codes; they don't raise them.
const isTsSource = (path: string): boolean => /\.tsx?$/.test(path) && !/\.test(-d)?\.tsx?$/.test(path) && !path.includes(join("src", "fixtures"));

const sources = [
  ...readdirSync(join(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, "packages", entry.name, "src")))
    .flatMap((entry) => files(join(root, "packages", entry.name, "src"), isTsSource)),
  ...files(join(root, "go", "gosolid"), (path) => path.endsWith(".go") && !path.endsWith("_test.go") && !path.includes("testdata")),
];

/** Each code used in source, with the first file that uses it. */
const used = new Map<string, string>();
for (const file of sources) {
  for (const [code] of readFileSync(file, "utf8").matchAll(codePattern)) {
    if (!used.has(code)) used.set(code, relative(root, file));
  }
}

interface Entry {
  readonly removed: boolean;
  readonly lines: readonly string[];
}

const catalog = new Map<string, Entry>();
const sections = readFileSync(join(root, "ERRORS.md"), "utf8").split(/^(?=## )/m);
for (const section of sections) {
  const [heading = "", ...lines] = section.trimEnd().split("\n");
  const match = /^## (GS\d{3})\b/.exec(heading);
  if (match === null) {
    if (heading.startsWith("## ")) problems.push(`ERRORS.md: "${heading}" is not a "## GSnnn title" heading`);
    continue;
  }
  const code = match[1] ?? "";
  if (catalog.has(code)) problems.push(`ERRORS.md: ${code} appears twice`);
  catalog.set(code, { removed: heading.includes("(removed)"), lines });
}

for (const [code, file] of used) {
  if (!catalog.has(code)) problems.push(`${file}: ${code} has no "## ${code}" entry in ERRORS.md`);
}
for (const [code, entry] of catalog) {
  if (!entry.removed && !used.has(code)) problems.push(`ERRORS.md: ${code} is not used in source; delete it or mark it (removed)`);
  for (const field of ["Cause", "Fix", "Source"]) {
    if (!entry.lines.some((line) => line.startsWith(`${field}: `))) problems.push(`ERRORS.md: ${code} has no ${field}: line`);
  }
  for (const line of entry.lines.filter((text) => text.startsWith("Source: "))) {
    for (const path of line.slice("Source: ".length).split(/,\s*/)) {
      if (!existsSync(join(root, path))) problems.push(`ERRORS.md: ${code} names the missing source ${path}`);
    }
  }
}

/** The `key: value` pairs of a SKILL.md's YAML frontmatter, and the body after it. */
function frontmatter(text: string): { fields: Map<string, string>; body: string } | undefined {
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (match === null) return undefined;
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split("\n")) {
    const pair = /^([a-z][a-z-]*):\s*(.*)$/.exec(line);
    if (pair === null) continue;
    const value = (pair[2] ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
    fields.set(pair[1] ?? "", value);
  }
  return { fields, body: match[2] ?? "" };
}

const skillsDir = join(root, "skills");
const skills = existsSync(skillsDir) ? readdirSync(skillsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
for (const dir of skills) {
  const where = `skills/${dir.name}/SKILL.md`;
  const path = join(skillsDir, dir.name, "SKILL.md");
  if (!existsSync(path)) {
    problems.push(`${where}: missing`);
    continue;
  }
  const parsed = frontmatter(readFileSync(path, "utf8"));
  if (parsed === undefined) {
    problems.push(`${where}: no YAML frontmatter between --- lines`);
    continue;
  }
  const name = parsed.fields.get("name") ?? "";
  const description = parsed.fields.get("description") ?? "";
  if (name !== dir.name) problems.push(`${where}: name "${name}" must match the folder "${dir.name}"`);
  if (name.length > 64) problems.push(`${where}: name is ${name.length} characters, max 64`);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) problems.push(`${where}: name must be lowercase letters, digits and single hyphens`);
  if (description === "") problems.push(`${where}: no description`);
  if (description.length > 1024) problems.push(`${where}: description is ${description.length} characters, max 1024`);
  const bodyLines = parsed.body.trimEnd().split("\n").length;
  if (bodyLines > 200) problems.push(`${where}: body is ${bodyLines} lines, max 200`);
}

if (problems.length > 0) {
  console.error(`check:skills found ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n${problems.map((p) => `  ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`check:skills: ${used.size} codes in source, ${catalog.size} in ERRORS.md, ${skills.length} skill(s), all in step`);
