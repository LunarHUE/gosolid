// Automatic clientOnly boundaries: in a module that runs on both sides,
// `import Chart from "./Chart.client"` becomes
// `const Chart = clientOnly(() => import("./Chart.client"))` when the import
// resolves to a `*.client.tsx` file. stripClientOnlyLoaders then drops the
// loader from the server bundle, as it does for a loader written by hand.
import { parseSync } from "vite";
import { blank } from "./boundaries.js";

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

const HELPER = "__gosolid_clientOnly";
const namesClient = (source: string): boolean => /\.client(\.tsx?)?$/.test(source);

/** The name of an import or export specifier, written as an identifier or as a string. */
const nameOf = (node: { readonly type: string; readonly name?: string; readonly value?: unknown }): unknown =>
  node.type === "Literal" ? node.value : node.name;

/**
 * Turns each default import in `code` for which `isBoundary` holds into a
 * `clientOnly()` component. Type imports go, since only TypeScript reads
 * them; what else a declaration imports stays. The components are declared on
 * the first line, where an import's hoisting would put them, and what they
 * replace becomes spaces, newlines kept, so every line keeps its number.
 */
export async function rewriteClientImports(code: string, file: string, isBoundary: (source: string) => Promise<boolean>): Promise<ClientImports> {
  const unsupported = new Map<string, UnsupportedClientImport>();
  if (!/\b(?:import|export)\b/.test(code)) return { code: undefined, unsupported };
  const { program } = parseSync(file.split("?")[0] ?? file, code);
  const gone: (readonly [number, number])[] = [];
  const declared: string[] = [];
  // What is left of a declaration that also imported a component.
  const kept: string[] = [];

  for (const statement of program.body) {
    if (statement.type === "ExportAllDeclaration") {
      if (statement.exportKind !== "type" && namesClient(statement.source.value)) unsupported.set(statement.source.value, "re-export");
      continue;
    }
    if (statement.type === "ExportNamedDeclaration") {
      if (statement.source === null || statement.exportKind === "type" || !namesClient(statement.source.value)) continue;
      const onlyTypes = statement.specifiers.length > 0 && statement.specifiers.every((specifier) => specifier.exportKind === "type");
      // `export { type X } from` leaves `export {} from` behind, which still loads the module.
      if (onlyTypes) gone.push([statement.start, statement.end]);
      else unsupported.set(statement.source.value, "re-export");
      continue;
    }
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;

    const source = statement.source.value;
    const values = statement.specifiers.filter((specifier) => specifier.type !== "ImportSpecifier" || specifier.importKind !== "type");
    if (values.length === 0) {
      if (!namesClient(source)) continue;
      if (statement.specifiers.length > 0) gone.push([statement.start, statement.end]);
      else unsupported.set(source, "side-effect");
      continue;
    }
    const components = values.filter(
      (specifier) => specifier.type === "ImportDefaultSpecifier" || (specifier.type === "ImportSpecifier" && nameOf(specifier.imported) === "default"),
    );
    const boundary = components.length > 0 && (await isBoundary(source));
    const others = boundary ? values.filter((specifier) => !components.includes(specifier)) : values;
    if (others.length > 0 && namesClient(source)) {
      unsupported.set(source, others.some((specifier) => specifier.type === "ImportNamespaceSpecifier") ? "namespace" : "named");
    }
    if (!boundary) continue;
    const from = code.slice(statement.source.start, statement.source.end);
    for (const { local } of components) declared.push(`const ${local.name} = /*#__PURE__*/ ${HELPER}(() => import(${from}));`);
    if (others.length > 0) {
      const text = others.map((specifier) => code.slice(specifier.start, specifier.end)).join(", ").replace(/\s+/g, " ");
      kept.push(`import ${others.some((specifier) => specifier.type === "ImportNamespaceSpecifier") ? text : `{ ${text} }`} from ${from};`);
    }
    gone.push([statement.start, statement.end]);
  }

  if (gone.length === 0) return { code: undefined, unsupported };
  const helper = declared.length === 0 ? "" : `import { clientOnly as ${HELPER} } from "@lunarhue/gosolid"; `;
  return { code: `${helper}${[...kept, ...declared, ""].join(" ")}${blank(code, gone)}`, unsupported };
}
