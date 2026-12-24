// Finds the stylesheets and assets the root layout's `Document` renders.
//
// The browser build drops `Document`, so nothing there would emit the CSS and
// files its HTML refers to. This follows the imports `Document` reaches,
// without loading a module into the browser build, and lists those files for
// the layout to import instead.
import { parseSync } from "vite";
import { moduleSide } from "./boundaries.js";
import { isStylesheet } from "./dev.js";

/** How `documentFiles` finds and reads modules. */
export interface DocumentGraph {
  /** Resolves an import, or gives undefined for a module that isn't bundled. */
  readonly resolve: (specifier: string, importer: string) => Promise<{ readonly id: string; readonly sideEffects: boolean } | undefined>;
  /** The source of a file, or undefined when it can't be read. */
  readonly read: (file: string) => string | undefined;
  /** Whether Vite takes the file for an asset without a `?url`. */
  readonly isAsset: (file: string) => boolean;
}

/** What the files `documentFiles` lists are. */
export interface DocumentFiles {
  /** The ids of the files behind each of the layout's imports, by specifier, in the order they would load. */
  readonly imports: ReadonlyMap<string, readonly string[]>;
  /** The ids among them that a browser build drops unless it is told not to. */
  readonly unread: ReadonlySet<string>;
}

/** Exported names something reads, or true for every one. An empty set only runs the module. */
type Names = ReadonlySet<string> | true;

interface Import {
  readonly source: string;
  readonly names: Names;
}

type Statement = ReturnType<typeof parseSync>["program"]["body"][number];
type Declaration = NonNullable<Extract<Statement, { type: "ExportNamedDeclaration" }>["declaration"]>;

interface Module {
  readonly code: string;
  readonly body: readonly Statement[];
}

const parse = (code: string, file: string): Module => ({ code, body: parseSync(file, code).program.body });

// Neither GoSolid nor Solid imports a stylesheet or an asset, and Document always imports GoSolid.
const framework = /^(?:@lunarhue\/gosolid(?:-intl)?|solid-js|@solidjs\/web)(?:\/|$)/;
const scriptFile = /\.[cm]?[jt]sx?$/;
const cssModule = /\.module\.[a-z]+$/;

const exportedName = (node: { readonly type: string; readonly name?: string; readonly value?: unknown }): string =>
  node.type === "Literal" ? String(node.value) : (node.name ?? "");

const words = (code: string): readonly string[] => code.match(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu) ?? [];

// The names a declaration may introduce. A destructuring pattern gives its keys and defaults too, which does no harm.
function declared(node: Statement | Declaration, code: string): readonly string[] {
  if (node.type === "VariableDeclaration") return node.declarations.flatMap(({ id }) => words(code.slice(id.start, id.end)));
  if ("id" in node && node.id !== null && node.id !== undefined && "name" in node.id && typeof node.id.name === "string") return [node.id.name];
  return [];
}

/** The imports that `wanted` of a module's exports reach, in source order, with the names they read. */
function reachedImports({ code, body }: Module, wanted: Names): Import[] {
  const wants = (name: string): boolean => wanted === true || wanted.has(name);

  // Every word in the statements that run anyway or export what is wanted,
  // then in the declarations those words name, and so on.
  const reached = new Set<string>();
  const waiting = new Map<string, (readonly string[])[]>();
  const add = (names: readonly string[]): void => {
    const queue = [...names];
    for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
      if (reached.has(name)) continue;
      reached.add(name);
      for (const more of waiting.get(name) ?? []) queue.push(...more);
    }
  };
  const wait = (names: readonly string[], node: { readonly start: number; readonly end: number }): void => {
    const text = words(code.slice(node.start, node.end));
    for (const name of names) waiting.set(name, [...(waiting.get(name) ?? []), text]);
  };
  const roots: string[] = [];
  for (const statement of body) {
    if (statement.type === "ImportDeclaration" || statement.type === "ExportAllDeclaration") continue;
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.source !== null) continue;
      for (const { local, exported } of statement.specifiers) if (wants(exportedName(exported))) roots.push(exportedName(local));
      if (statement.declaration === null) continue;
      const names = declared(statement.declaration, code);
      wait(names, statement);
      roots.push(...names.filter(wants));
    } else if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      if (declaration.type === "FunctionDeclaration" || declaration.type === "ClassDeclaration") wait(declared(declaration, code), statement);
      if (wants("default")) roots.push(...words(code.slice(statement.start, statement.end)));
    } else {
      const names = declared(statement, code);
      wait(names, statement);
      if (names.length === 0 || wanted === true) roots.push(...words(code.slice(statement.start, statement.end)));
    }
  }
  add(roots);

  const imports: Import[] = [];
  for (const statement of body) {
    if (statement.type === "ImportDeclaration") {
      if (statement.importKind === "type") continue;
      const values = statement.specifiers.filter((specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type");
      if (values.length === 0 && statement.specifiers.length > 0) continue;
      const read = values.filter(({ local }) => reached.has(local.name));
      const names = read.map((specifier) =>
        specifier.type === "ImportNamespaceSpecifier" ? true : specifier.type === "ImportDefaultSpecifier" ? "default" : exportedName(specifier.imported),
      );
      imports.push({ source: statement.source.value, names: names.includes(true) || new Set(names.filter((name) => name !== true)) });
    } else if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
      const names = statement.exported === null ? wanted : wants(exportedName(statement.exported)) || new Set<string>();
      imports.push({ source: statement.source.value, names });
    } else if (statement.type === "ExportNamedDeclaration" && statement.source !== null && statement.exportKind !== "type") {
      const names = statement.specifiers.filter(({ exported }) => wants(exportedName(exported))).map(({ local }) => exportedName(local));
      imports.push({ source: statement.source.value, names: new Set(names) });
    }
  }
  return imports;
}

/**
 * The stylesheets and assets `Document` in `layout`, whose source is `code`,
 * reaches through static imports. Plain stylesheets count wherever they are
 * imported, CSS modules and assets only where something reads them. As in dev,
 * the stylesheets of `*.server` modules don't count, and what `*.client`
 * modules import is the browser's own.
 */
export async function documentFiles(code: string, layout: string, graph: DocumentGraph): Promise<DocumentFiles> {
  const unread = new Set<string>();
  // Modules read so far, since each set of names read from one looks at it again.
  const modules = new Map<string, Module | undefined>();
  const load = (file: string): Module | undefined => {
    if (!modules.has(file)) {
      const text = graph.read(file);
      modules.set(file, text === undefined ? undefined : parse(text, file));
    }
    return modules.get(file);
  };
  const follow = async ({ source, names }: Import, importer: string, seen: Set<string>, files: Set<string>): Promise<void> => {
    if (framework.test(source)) return;
    const found = await graph.resolve(source, importer);
    if (found === undefined || found.id.startsWith("\0")) return;
    const { id } = found;
    const runs = names === true || names.size > 0;
    const at = id.indexOf("?");
    const file = at === -1 ? id : id.slice(0, at);
    const query = new URLSearchParams(at === -1 ? "" : id.slice(at + 1));
    if (["raw", "inline", "worker", "sharedworker"].some((key) => query.has(key))) return;
    if (isStylesheet(file)) {
      const url = query.has("url");
      const quiet = url || cssModule.test(file);
      if (quiet && !runs) return;
      if (!url && moduleSide(importer) === "server") return;
      files.add(id);
      if (quiet) unread.add(id);
      return;
    }
    if (query.has("url") || graph.isAsset(file)) {
      if (runs) files.add(id);
      return;
    }
    if (at !== -1 || !scriptFile.test(file) || moduleSide(file) === "client") return;
    if (!runs && !found.sideEffects) return;
    const key = `${id}\n${names === true ? "*" : [...names].join()}`;
    if (seen.has(key)) return;
    seen.add(key);
    const module = load(file);
    if (module === undefined) return;
    // In order, since the order of stylesheets is their cascade.
    // oxlint-disable-next-line no-await-in-loop
    for (const next of reachedImports(module, names)) await follow(next, file, seen, files);
  };
  const imports = new Map<string, readonly string[]>();
  for (const entry of reachedImports(parse(code, layout), new Set(["Document"]))) {
    // An import Document doesn't read stays in the browser build as it is.
    if (entry.names !== true && entry.names.size === 0) continue;
    const files = new Set<string>(imports.get(entry.source));
    // oxlint-disable-next-line no-await-in-loop
    await follow(entry, layout, new Set(), files);
    if (files.size > 0) imports.set(entry.source, [...files]);
  }
  return { imports, unread };
}
