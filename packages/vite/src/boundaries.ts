// Client/server module boundaries.
//
// - `*.client.ts(x)` modules hold browser-only code, so the server bundle
//   may not import them.
// - `*.server.ts(x)` modules and the server entry only run in QuickJS, so
//   the browser build may not import them.
// - The root layout's `Document` export only renders on the server, so the
//   browser build drops it, along with the imports only it uses, such as
//   `<Head />` from `@lunarhue/gosolid/server`. The stylesheets and assets
//   those imports lead to stay. See document-files.ts.
// - A default import of a `*.client.tsx` component in a module both sides run
//   becomes a clientOnly() boundary. See client-imports.ts.
// - `clientOnly(() => import("./Widget"))` loses its loader in the server
//   bundle, so the widget never enters ssr.js even though that bundle is one
//   file with every dynamic import inlined.
//
// `import type` is erased before Vite resolves anything, so it crosses
// either boundary freely.
import { parseSync } from "vite";
import type { UnsupportedClientImport } from "./client-imports.js";

/** Where a module may run, by its file name: `*.client.ts(x)` or `*.server.ts(x)`. */
export function moduleSide(file: string): "client" | "server" | undefined {
  const match = /\.(client|server)\.tsx?$/.exec(file.split("?")[0] ?? file);
  return match?.[1] === "client" ? "client" : match?.[1] === "server" ? "server" : undefined;
}

/** Whether `id` could name a `*.client`, `*.server` or app module, before resolving it. Cheap, so resolveId can skip most imports. */
export const mayCross = (id: string, appFiles: readonly string[]): boolean => {
  const path = id.split("?")[0] ?? id;
  if (/\.(client|server)(\.tsx?)?$/.test(path)) return true;
  return appFiles.some((file) => {
    const base = file.slice(file.lastIndexOf("/") + 1).replace(/\.tsx?$/, "");
    return path.endsWith(base) || path.endsWith(`${base}.tsx`) || path.endsWith(`${base}.ts`);
  });
};

// Why an import of a *.client.tsx module didn't become a boundary, and what to write instead.
const unsupportedImports: Readonly<Record<UnsupportedClientImport, string>> = {
  named:
    "Only a default import becomes a clientOnly boundary, and this one also takes named values. Default-export the component, " +
    'import types with import type, and move shared values to a module without .client.',
  namespace: 'Only a default import becomes a clientOnly boundary, not import * as. Write import Widget from "./Widget.client".',
  "re-export":
    "A re-export doesn't become a clientOnly boundary. In the barrel, write import Widget from \"./Widget.client\" and then export { Widget }, " +
    "or use export type for types only.",
  "side-effect": 'An import for side effects has no component to render. Load it with if (!isServer) { await import("…") }, or import it from a .client module.',
};

/** The message a build fails with when the server bundle imports a `*.client` module, with advice for the kind of import when known. */
export function clientImportError(file: string, importer: string | undefined, unsupported?: UnsupportedClientImport): string {
  const from = importer === undefined ? "" : ` from ${importer}`;
  const advice =
    unsupported === undefined
      ? `Load it with clientOnly(() => import("…")), import it inside if (!isServer) { … }, or move the route to page.client.tsx.`
      : unsupportedImports[unsupported];
  return `gosolid[GS101]: the server bundle imports the browser-only module ${file}${from}. ${advice}`;
}

/** The message a build fails with when the browser build imports a server-only module. */
export function serverImportError(file: string, importer: string | undefined): string {
  const from = importer === undefined ? "" : ` from ${importer}`;
  return `gosolid[GS102]: the browser build imports the server-only module ${file}${from}. Import only its types with import type, or move the shared code to a module without .server.`;
}

const MARKER = "__gosolid_client_module:";

/**
 * A line to append to a `*.client` module in a server build. Only a dynamic
 * import can bring one in, and the bundler drops it when that import sits in
 * a dead `if (!isServer)` branch. The string survives minifying, so
 * `clientModulesIn` finds a module that stayed.
 */
export const clientModuleMarker = (file: string): string => `\nglobalThis.__gosolid_client_module = ${JSON.stringify(MARKER + file)};\n`;

/** The `*.client` modules whose marker is in `code`. */
export function clientModulesIn(code: string): string[] {
  return [...code.matchAll(/__gosolid_client_module:([^"'`]+)/g)].map((match) => match[1] ?? "");
}

/** The modules `clientOnly` is imported from. */
const CLIENT_ONLY_SOURCES: readonly string[] = ["@lunarhue/gosolid"];

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) walk(item, visit);
    } else if (isNode(value)) {
      walk(value, visit);
    }
  }
}

const name = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Identifier" && typeof node.name === "string" ? node.name : undefined;

/**
 * `code` with the arguments of every `clientOnly(...)` call blanked out, or
 * undefined when it has none. `clientOnly` must be imported from
 * `@lunarhue/gosolid`, by name or through a namespace. The arguments become
 * spaces, newlines kept, so every other line and column stays where it was
 * and the module needs no new source map. `file` picks the parser's
 * language by its extension.
 */
export function stripClientOnlyLoaders(code: string, file: string): string | undefined {
  if (!code.includes("clientOnly")) return undefined;
  const { program } = parseSync(file.split("?")[0] ?? file, code);
  const locals = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || !CLIENT_ONLY_SOURCES.includes(statement.source.value)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
      else if (specifier.type === "ImportSpecifier" && name(specifier.imported) === "clientOnly") locals.add(specifier.local.name);
    }
  }
  if (locals.size === 0 && namespaces.size === 0) return undefined;

  const isClientOnly = (callee: unknown): boolean => {
    const local = name(callee);
    if (local !== undefined) return locals.has(local);
    if (!isNode(callee) || callee.type !== "MemberExpression" || callee.computed === true) return false;
    const object = name(callee.object);
    return object !== undefined && namespaces.has(object) && name(callee.property) === "clientOnly";
  };
  const ranges: (readonly [number, number])[] = [];
  if (!isNode(program)) return undefined;
  walk(program, (node) => {
    const args = node.arguments;
    if (node.type !== "CallExpression" || !Array.isArray(args) || args.length === 0 || !isClientOnly(node.callee)) return;
    const first: unknown = args[0];
    // Up to the closing parenthesis, so a trailing comma goes too.
    if (isNode(first)) ranges.push([first.start, node.end - 1]);
  });
  if (ranges.length === 0) return undefined;
  return blank(code, ranges);
}

// The blanked copy of `code`: each range turned to spaces, newlines kept, so
// every other line and column stays where it was.
function blank(code: string, ranges: readonly (readonly [number, number])[]): string {
  let out = "";
  let at = 0;
  // oxlint-disable-next-line unicorn/no-array-sort -- a copy of its own
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    out += code.slice(at, start) + code.slice(start, end).replace(/[^\n\r]/g, " ");
    at = end;
  }
  return out + code.slice(at);
}

const mentions = (code: string, local: string): boolean => new RegExp(`(?<![\\w$])${local.replaceAll("$", "\\$")}(?![\\w$])`).test(code);

// The TypeScript syntax that can hold a value. Everything else is a type, which the build erases.
const tsValues = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSImportEqualsDeclaration",
  "TSQualifiedName",
  "TSExportAssignment",
  "TSParameterProperty",
]);

/**
 * Adds the names `node` may read as values. Strings, comments, JSX text,
 * types, and the names of properties and JSX attributes don't count. A local
 * binding's name does, even when it shadows an import, so an import is never
 * dropped by mistake.
 */
function collectNames(node: Node, out: Set<string>): void {
  if (node.type.startsWith("TS") && !tsValues.has(node.type)) return;
  if ((node.type === "Identifier" || node.type === "JSXIdentifier") && typeof node.name === "string") out.add(node.name);
  for (const key of Object.keys(node)) {
    if (key === "property" && node.type === "MemberExpression" && node.computed !== true) continue;
    if (key === "key" && node.computed !== true) continue;
    if (key === "property" && node.type === "JSXMemberExpression") continue;
    if (key === "name" && node.type === "JSXAttribute") continue;
    const value = node[key];
    // A lowercase tag such as <header> is an element, not a component.
    if (key === "name" && isNode(value) && value.type === "JSXIdentifier" && /^[a-z]/.test(String(value.name))) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) collectNames(item, out);
    } else if (isNode(value)) {
      collectNames(value, out);
    }
  }
}

/**
 * The root layout `code` without its `Document` export, written as
 * `export function Document` or `export const Document`, or undefined when
 * it has none. Import declarations whose every binding only `Document`
 * uses go too, so the browser build never loads
 * `@lunarhue/gosolid/server` for it. What goes becomes spaces, newlines
 * kept, so the module needs no new source map. `file` picks the parser's
 * language by its extension. `files` has the stylesheets and assets `Document`
 * needs, by the specifier of the import that leads to them. Each import is
 * followed by theirs on the same line, or replaced by them if it goes.
 */
export function stripDocument(code: string, file: string, files: ReadonlyMap<string, readonly string[]> = new Map()): string | undefined {
  if (!code.includes("Document")) return undefined;
  const { program } = parseSync(file.split("?")[0] ?? file, code);
  const documents: (readonly [number, number])[] = [];
  const used = new Set<string>();
  const imports: { readonly range: readonly [number, number]; readonly locals: readonly string[]; readonly source: string }[] = [];
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") {
      const locals = statement.specifiers.map((specifier) => specifier.local.name);
      if (locals.length > 0) imports.push({ range: [statement.start, statement.end], locals, source: statement.source.value });
      continue;
    }
    const declaration = statement.type === "ExportNamedDeclaration" ? statement.declaration : null;
    const named =
      declaration?.type === "FunctionDeclaration"
        ? declaration.id?.name === "Document"
        : declaration?.type === "VariableDeclaration" &&
          declaration.declarations.length === 1 &&
          name(declaration.declarations[0]?.id) === "Document";
    if (named) documents.push([statement.start, statement.end]);
    else if (isNode(statement)) collectNames(statement, used);
  }
  if (documents.length === 0) return undefined;
  const inDocument = documents.map(([start, end]) => code.slice(start, end)).join("\n");
  const unused = imports.filter(({ locals }) => locals.every((local) => mentions(inDocument, local) && !used.has(local)));
  const stripped = blank(code, [...documents, ...unused.map((entry) => entry.range)]);
  let out = "";
  let at = 0;
  const placed = new Set<string>();
  for (const { range, source } of imports) {
    if (placed.has(source)) continue;
    placed.add(source);
    out += stripped.slice(at, range[1]) + (files.get(source) ?? []).map((id) => `;import ${JSON.stringify(id)};`).join("");
    at = range[1];
  }
  return out + stripped.slice(at);
}
