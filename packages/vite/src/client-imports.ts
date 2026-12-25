// Automatic clientOnly boundaries: in a module that runs on both sides,
// `import Chart from "./Chart.client"` becomes
// `const Chart = clientOnly(() => import("./Chart.client"))` when the import
// resolves to a `*.client.tsx` file. stripClientOnlyLoaders then drops the
// loader from the server bundle, as it does for a loader written by hand.
// In the browser build that call sits in a module of its own, one per
// component, so every importer shares what one of them loaded.
//
// A module that only runs in the browser keeps its static import. TypeScript
// can't tell the two apart, so there the component is wrapped to take
// `fallback` and have `preload()` too, without a boundary.
import { parseSync } from "vite";

/** Whether `file`, a resolved module id, is a component module an import can turn into a boundary. */
export const isClientComponent = (file: string): boolean => file.endsWith(".client.tsx");

/** An import of a `*.client.tsx` module that can't become a boundary. */
export type UnsupportedClientImport = "named" | "namespace" | "re-export" | "side-effect";

/** What `rewriteClientImports` found in one module. */
export interface ClientImports {
  /** The module with its boundaries, or undefined when nothing changed. */
  readonly code: string | undefined;
  /** Why an import that names a `.client` module stays as it was, by specifier. The server bundle fails on these. */
  readonly unsupported: ReadonlyMap<string, UnsupportedClientImport>;
}

/**
 * Where the importing module runs. A `universal` one gets a `clientOnly()`
 * component, which loads in the browser after hydration. A `browser` one, a
 * `*.client` module or the client entry, keeps its static import and gets the
 * component through `eagerClientComponent()`, so it has the same type.
 */
export type ClientImporter = "universal" | "browser";

const LAZY = "__gosolid_clientOnly";
const EAGER = "__gosolid_eagerClient";
const namesClient = (source: string): boolean => /\.client(\.tsx?)?$/.test(source);
// TypeScript reads Chart.d.client.ts for "./Chart.client" alone. With an
// extension, or behind an alias without .client, it reads the component.
const hasBoundaryTypes = (source: string): boolean => source.endsWith(".client");

/** The name of an import or export specifier, written as an identifier or as a string. */
const nameOf = (node: { readonly type: string; readonly name?: string; readonly value?: unknown }): unknown =>
  node.type === "Literal" ? node.value : node.name;

/**
 * Turns each default import in `code` for which `boundaryOf` holds into the
 * component `importer` should get. For a universal module `boundaryOf` may
 * return the id of a module that default-exports the component, to import it
 * from. In such a module type imports go, since only TypeScript reads them;
 * what else a declaration imports stays.
 * The components are declared on the first line, where an import's hoisting
 * would put them, and what they replace goes, newlines kept, so
 * every line keeps its number. The imports this adds go last, so they run
 * after the module's own.
 */
export async function rewriteClientImports(
  code: string,
  file: string,
  importer: ClientImporter,
  boundaryOf: (source: string) => Promise<boolean | string>,
): Promise<ClientImports> {
  const unsupported = new Map<string, UnsupportedClientImport>();
  if (!/\b(?:import|export)\b/.test(code)) return { code: undefined, unsupported };
  const { program } = parseSync(file.split("?")[0] ?? file, code);
  const edits: (readonly [start: number, end: number, text: string])[] = [];
  const declared: string[] = [];
  const shared: string[] = [];
  const browser = importer === "browser";
  let count = 0;
  // The static import a browser module keeps, under a name of its own, with the component declared from it.
  const keepImport = (from: string, local: string): string => {
    const raw = `__gosolid_client${count++}`;
    declared.push(`const ${local} = /*#__PURE__*/ ${EAGER}(() => ${raw});`);
    return `import ${raw} from ${from};`;
  };

  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind !== "type" && namesClient(statement.source.value)) unsupported.set(statement.source.value, "re-export");
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.source === null || statement.exportKind === "type" || !namesClient(statement.source.value)) continue;
      const source = statement.source.value;
      const values = statement.specifiers.filter((specifier) => specifier.exportKind !== "type");
      const components = values.filter((specifier) => nameOf(specifier.local) === "default");
      if (browser) {
        if (components.length === 0 || !hasBoundaryTypes(source) || (await boundaryOf(source)) === false) continue;
        const from = code.slice(statement.source.start, statement.source.end);
        const text = components.map(({ exported }) => {
          const local = `__gosolid_export${count}`;
          return `${keepImport(from, local)} export { ${local} as ${code.slice(exported.start, exported.end)} };`;
        });
        const others = values.filter((specifier) => !components.includes(specifier));
        if (others.length > 0) text.push(`export { ${others.map(({ start, end }) => code.slice(start, end)).join(", ")} } from ${from};`);
        edits.push([statement.start, statement.end, text.join(" ")]);
      } else if (values.length === 0 && statement.specifiers.length > 0) {
        // `export { type X } from` leaves `export {} from` behind, which still loads the module.
        edits.push([statement.start, statement.end, ""]);
      } else {
        unsupported.set(source, "re-export");
      }
      continue;
    }
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;

    const source = statement.source.value;
    if (browser && !hasBoundaryTypes(source)) continue;
    const values = statement.specifiers.filter((specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type");
    if (values.length === 0) {
      if (browser || !namesClient(source)) continue;
      if (statement.specifiers.length > 0) edits.push([statement.start, statement.end, ""]);
      else unsupported.set(source, "side-effect");
      continue;
    }
    const components = values.filter(
      (specifier) => specifier.type === "ImportDefaultSpecifier" || (specifier.type === "ImportSpecifier" && nameOf(specifier.imported) === "default"),
    );
    const boundary = components.length > 0 && (await boundaryOf(source));
    const others = boundary !== false ? values.filter((specifier) => !components.includes(specifier)) : values;
    const isNamespace = others.some((specifier) => specifier.type === "ImportNamespaceSpecifier");
    if (others.length > 0 && namesClient(source)) unsupported.set(source, isNamespace ? "namespace" : "named");
    if (boundary === false) continue;
    const from = code.slice(statement.source.start, statement.source.end);
    const text: string[] = [];
    for (const { local } of components) {
      if (browser) text.push(keepImport(from, local.name));
      else if (typeof boundary === "string") shared.push(`import ${local.name} from ${JSON.stringify(boundary)};`);
      else declared.push(`const ${local.name} = /*#__PURE__*/ ${LAZY}(() => import(${from}));`);
    }
    if (others.length > 0) {
      const names = others.map(({ start, end }) => code.slice(start, end)).join(", ");
      text.push(`import ${isNamespace ? names : `{ ${names} }`} from ${from};`);
    }
    edits.push([statement.start, statement.end, text.join(" ")]);
  }

  if (edits.length === 0) return { code: undefined, unsupported };
  const rest = replaceRanges(code, edits);
  const helper = browser ? `eagerClientComponent as ${EAGER}` : `clientOnly as ${LAZY}`;
  if (declared.length > 0) shared.push(`import { ${helper} } from "@lunarhue/gosolid";`);
  if (shared.length === 0) return { code: rest, unsupported };
  return { code: `${[...declared, rest].join(" ")}\n${shared.join(" ")}\n`, unsupported };
}

/** `code` with each range replaced by its text, on the range's first line, and the range's newlines after it. */
function replaceRanges(code: string, edits: readonly (readonly [number, number, string])[]): string {
  let out = "";
  let at = 0;
  for (const [start, end, text] of edits) {
    out += code.slice(at, start) + text.replace(/\s+/g, " ") + code.slice(start, end).replace(/[^\n\r]/g, "");
    at = end;
  }
  return out + code.slice(at);
}
