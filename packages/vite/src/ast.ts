// What the plugin's source checks and rewrites share for reading Vite's syntax tree.
import { parseSync } from "vite";

/** A syntax tree node whose fields haven't been checked. */
export interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

/** Parses `code`. The extension of `file`, a module id that may have a query, picks the language. */
export const parseModule = (code: string, file: string): ReturnType<typeof parseSync>["program"] => parseSync(file.split("?")[0] ?? file, code).program;

export const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

/** The nodes in a field that holds a list. */
export const nodesIn = (value: unknown): readonly AstNode[] => (Array.isArray(value) ? value.filter(isNode) : []);

/** The name of an identifier, or undefined for any other node. */
export const identName = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Identifier" && typeof node.name === "string" ? node.name : undefined;

/** Calls `visit` with every child node of `node`, in source order, and the field it is in. */
export function eachChild(node: object, visit: (child: AstNode, key: string) => void): void {
  for (const [key, value] of Object.entries(node)) {
    for (const child of Array.isArray(value) ? value : [value]) if (isNode(child)) visit(child, key);
  }
}

/** TypeScript syntax around a value that compiles to the value alone, such as `x as T` and `x!`. */
export const TS_VALUE_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);
