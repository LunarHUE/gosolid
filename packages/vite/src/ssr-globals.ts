// Static SSR browser-global checks (GS104) run during the Vite `ssr` transform.
//
// Two deliberately narrow rules keep false positives near zero:
//   Rule A: unguarded read of a browser global at module top-level scope.
//   Rule B: unguarded read directly in the body of the first function passed to
//           `createEffect`, `createRenderEffect`, or `createMemo` imported from `solid-js`.
import { parseSync } from "vite";

/** How the Vite plugin reports GS104 browser-global reads during SSR transforms. */
export type SsrGlobalsMode = "warn" | "error" | "off";

/** One static SSR browser-global finding. */
export interface SsrGlobalFinding {
  readonly code: "GS104";
  readonly global: string;
  readonly rule: "module-scope" | "solid-compute";
  readonly primitive?: "createEffect" | "createRenderEffect" | "createMemo";
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

const BROWSER_GLOBALS = new Set([
  "window",
  "document",
  "navigator",
  "self",
  "location",
  "history",
  "screen",
  "visualViewport",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "cookieStore",
  "matchMedia",
  "getComputedStyle",
  "getSelection",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "alert",
  "confirm",
  "prompt",
  "scrollTo",
  "innerWidth",
  "innerHeight",
  "devicePixelRatio",
  "customElements",
  "HTMLElement",
  "Element",
  "Node",
  "Document",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "PerformanceObserver",
  "BroadcastChannel",
  "Worker",
  "SharedWorker",
  "WebSocket",
  "EventSource",
  "XMLHttpRequest",
  "FileReader",
  "Notification",
  "DOMParser",
  "XMLSerializer",
  "CSSStyleSheet",
  "AudioContext",
  "RTCPeerConnection",
]);

type ServerPrimitive = "createEffect" | "createRenderEffect" | "createMemo";
const isServerPrimitive = (name: string): name is ServerPrimitive =>
  name === "createEffect" || name === "createRenderEffect" || name === "createMemo";

interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" && value !== null && typeof (value as { type?: unknown }).type === "string";

const identName = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Identifier" && typeof node.name === "string" ? node.name : undefined;

const stringVal = (node: unknown): string | undefined =>
  isNode(node) && node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;

function collectPatternNames(pattern: unknown, out: Set<string>): void {
  if (!isNode(pattern)) return;
  switch (pattern.type) {
    case "Identifier":
      if (typeof pattern.name === "string") out.add(pattern.name);
      return;
    case "RestElement":
      collectPatternNames(pattern.argument, out);
      return;
    case "AssignmentPattern":
      collectPatternNames(pattern.left, out);
      return;
    case "ArrayPattern":
      if (Array.isArray(pattern.elements)) {
        for (const el of pattern.elements) collectPatternNames(el, out);
      }
      return;
    case "ObjectPattern":
      if (Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties) {
          if (isNode(prop)) {
            if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
            else collectPatternNames(prop.value, out);
          }
        }
      }
      return;
  }
}

function collectBlockDeclarations(statements: readonly unknown[], out: Set<string>): void {
  for (const stmt of statements) {
    if (!isNode(stmt)) continue;
    if (stmt.type === "VariableDeclaration" && Array.isArray(stmt.declarations)) {
      for (const decl of stmt.declarations) {
        if (isNode(decl)) collectPatternNames(decl.id, out);
      }
    } else if ((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && isNode(stmt.id)) {
      const n = identName(stmt.id);
      if (n !== undefined) out.add(n);
    } else if (stmt.type === "ExportNamedDeclaration" && isNode(stmt.declaration)) {
      collectBlockDeclarations([stmt.declaration], out);
    } else if (stmt.type === "ExportDefaultDeclaration" && isNode(stmt.declaration)) {
      collectBlockDeclarations([stmt.declaration], out);
    }
  }
}

function unwrapParens(node: unknown): AstNode | undefined {
  let cur = isNode(node) ? node : undefined;
  while (cur !== undefined && cur.type === "ParenthesizedExpression" && isNode(cur.expression)) {
    cur = cur.expression;
  }
  return cur;
}

/**
 * Classifies a guard test expression:
 * - `"client-if-true"`: the true branch runs only in the browser (`!isServer`, `typeof window !== "undefined"`).
 * - `"client-if-false"`: the false branch runs only in the browser (`isServer`, `typeof window === "undefined"`).
 */
function classifyGuard(test: unknown, isServerNames: ReadonlySet<string>): "client-if-true" | "client-if-false" | undefined {
  const expr = unwrapParens(test);
  if (expr === undefined) return undefined;
  if (expr.type === "Identifier" && typeof expr.name === "string" && isServerNames.has(expr.name)) {
    return "client-if-false";
  }
  if (expr.type === "UnaryExpression" && expr.operator === "!") {
    const inner = classifyGuard(expr.argument, isServerNames);
    if (inner === "client-if-true") return "client-if-false";
    if (inner === "client-if-false") return "client-if-true";
    return undefined;
  }
  if (expr.type === "BinaryExpression" && typeof expr.operator === "string") {
    const op = expr.operator;
    const isEq = op === "===" || op === "==";
    const isNeq = op === "!==" || op === "!=";
    if (!isEq && !isNeq) return undefined;
    const left = unwrapParens(expr.left);
    const right = unwrapParens(expr.right);
    const isTypeofBrowser = (n: AstNode | undefined): boolean => {
      if (n === undefined || n.type !== "UnaryExpression" || n.operator !== "typeof") return false;
      const arg = identName(unwrapParens(n.argument));
      return arg !== undefined && BROWSER_GLOBALS.has(arg);
    };
    const isUndefinedLit = (n: AstNode | undefined): boolean => stringVal(n) === "undefined";
    if ((isTypeofBrowser(left) && isUndefinedLit(right)) || (isTypeofBrowser(right) && isUndefinedLit(left))) {
      return isNeq ? "client-if-true" : "client-if-false";
    }
  }
  if (expr.type === "LogicalExpression" && expr.operator === "&&") {
    if (classifyGuard(expr.left, isServerNames) === "client-if-true" || classifyGuard(expr.right, isServerNames) === "client-if-true") {
      return "client-if-true";
    }
  }
  return undefined;
}

function endsInEarlyExit(stmt: unknown): boolean {
  if (!isNode(stmt)) return false;
  if (stmt.type === "ReturnStatement" || stmt.type === "ThrowStatement") return true;
  if (stmt.type === "BlockStatement" && Array.isArray(stmt.body) && stmt.body.length > 0) {
    return endsInEarlyExit(stmt.body[stmt.body.length - 1]);
  }
  return false;
}

function lineCol(code: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < offset && i < code.length; i += 1) {
    if (code.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: offset - lastNewline };
}

function hasClientSsrSource(call: AstNode): boolean {
  const args = call.arguments;
  if (!Array.isArray(args)) return false;
  for (const arg of args.slice(1)) {
    const obj = unwrapParens(arg);
    if (obj === undefined || obj.type !== "ObjectExpression" || !Array.isArray(obj.properties)) continue;
    for (const prop of obj.properties) {
      if (!isNode(prop) || prop.type !== "Property" || prop.computed === true) continue;
      if (identName(prop.key) === "ssrSource" && stringVal(unwrapParens(prop.value)) === "client") {
        return true;
      }
    }
  }
  return false;
}

/**
 * Checks `code` for Rule A (module-scope browser global reads) and Rule B
 * (browser global reads inside the first callback of Solid 2's `createEffect`,
 * `createRenderEffect`, or `createMemo`). Returns any findings in source order.
 */
export function findSsrGlobalReads(code: string, file: string): SsrGlobalFinding[] {
  // Fast skip when no browser global identifier appears anywhere in the text.
  let maybeHasGlobal = false;
  for (const name of BROWSER_GLOBALS) {
    if (code.includes(name)) {
      maybeHasGlobal = true;
      break;
    }
  }
  if (!maybeHasGlobal) return [];

  const cleanFile = file.split("?")[0] ?? file;
  const { program } = parseSync(cleanFile, code);
  if (!isNode(program) || !Array.isArray(program.body)) return [];

  const solidPrimitives = new Map<string, "createEffect" | "createRenderEffect" | "createMemo">();
  const solidNamespaces = new Set<string>();
  const isServerNames = new Set<string>();
  const topScope = new Set<string>();

  for (const stmt of program.body) {
    if (!isNode(stmt)) continue;
    if (stmt.type === "ImportDeclaration" && isNode(stmt.source) && typeof stmt.source.value === "string" && Array.isArray(stmt.specifiers)) {
      const src = stmt.source.value;
      for (const spec of stmt.specifiers) {
        if (!isNode(spec)) continue;
        const local = identName(spec.local);
        if (local !== undefined) topScope.add(local);
        if (src === "solid-js") {
          if (spec.type === "ImportNamespaceSpecifier" && local !== undefined) solidNamespaces.add(local);
          else if (spec.type === "ImportSpecifier" && local !== undefined) {
            const imported = identName(spec.imported);
            if (imported !== undefined && isServerPrimitive(imported)) {
              solidPrimitives.set(local, imported);
            }
          }
        } else if (src === "@solidjs/web" && spec.type === "ImportSpecifier" && local !== undefined && identName(spec.imported) === "isServer") {
          isServerNames.add(local);
        }
      }
    }
  }
  collectBlockDeclarations(program.body, topScope);

  const findings: SsrGlobalFinding[] = [];
  const reportedOffsets = new Set<number>();

  const report = (node: AstNode, global: string, rule: "module-scope" | "solid-compute", primitive?: "createEffect" | "createRenderEffect" | "createMemo"): void => {
    if (reportedOffsets.has(node.start)) return;
    reportedOffsets.add(node.start);
    const { line, column } = lineCol(code, node.start);
    const message =
      rule === "module-scope"
        ? `gosolid[GS104]: ${cleanFile}:${line}:${column}: browser global "${global}" is read at module scope during SSR. Guard it with isServer / typeof ${global} !== "undefined", move it into onSettled(), or load this module with clientOnly(() => import(...)).`
        : `gosolid[GS104]: ${cleanFile}:${line}:${column}: browser global "${global}" is read inside the first function of ${primitive}() (Solid 2 runs it during SSR). Read "${global}" in the second function of createEffect() or inside onSettled().`;
    findings.push(primitive === undefined ? { code: "GS104", global, rule, line, column, message } : { code: "GS104", global, rule, primitive, line, column, message });
  };

  const matchSolidPrimitive = (callee: unknown): "createEffect" | "createRenderEffect" | "createMemo" | undefined => {
    const local = identName(callee);
    if (local !== undefined) return solidPrimitives.get(local);
    if (isNode(callee) && callee.type === "MemberExpression" && callee.computed !== true) {
      const obj = identName(callee.object);
      const prop = identName(callee.property);
      if (obj !== undefined && prop !== undefined && solidNamespaces.has(obj) && isServerPrimitive(prop)) {
        return prop;
      }
    }
    return undefined;
  };

  // Walks expressions/statements at the active level (without descending into
  // nested function bodies) to flag unguarded reads of browser globals.
  const scanActive = (
    node: unknown,
    scope: ReadonlySet<string>,
    rule: "module-scope" | "solid-compute",
    primitive?: "createEffect" | "createRenderEffect" | "createMemo",
  ): void => {
    if (!isNode(node)) return;
    if (node.type.startsWith("TS")) return;

    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        // Do not descend into nested functions for Rule A / direct Rule B.
        return;

      case "ImportDeclaration":
      case "ExportAllDeclaration":
        return;

      case "Identifier": {
        const n = identName(node);
        if (n !== undefined && BROWSER_GLOBALS.has(n) && !scope.has(n)) {
          report(node, n, rule, primitive);
        }
        return;
      }

      case "UnaryExpression":
        if (node.operator === "typeof") return;
        scanActive(node.argument, scope, rule, primitive);
        return;

      case "MemberExpression":
        scanActive(node.object, scope, rule, primitive);
        if (node.computed === true) scanActive(node.property, scope, rule, primitive);
        return;

      case "Property":
      case "ObjectProperty":
        if (node.computed === true) scanActive(node.key, scope, rule, primitive);
        scanActive(node.value, scope, rule, primitive);
        return;

      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.computed === true) scanActive(node.key, scope, rule, primitive);
        if (node.type === "PropertyDefinition" && node.static === true) {
          scanActive(node.value, scope, rule, primitive);
        }
        return;

      case "VariableDeclarator":
        scanActive(node.init, scope, rule, primitive);
        return;

      case "AssignmentExpression":
        // Ignore assignment to a local variable; scan RHS and computed/member LHS.
        if (isNode(node.left) && node.left.type !== "Identifier") {
          scanActive(node.left, scope, rule, primitive);
        }
        scanActive(node.right, scope, rule, primitive);
        return;

      case "LogicalExpression": {
        scanActive(node.left, scope, rule, primitive);
        const guard = classifyGuard(node.left, isServerNames);
        if (node.operator === "&&" && guard === "client-if-true") return;
        if (node.operator === "||" && guard === "client-if-false") return;
        scanActive(node.right, scope, rule, primitive);
        return;
      }

      case "ConditionalExpression": {
        scanActive(node.test, scope, rule, primitive);
        const guard = classifyGuard(node.test, isServerNames);
        if (guard !== "client-if-true") scanActive(node.consequent, scope, rule, primitive);
        if (guard !== "client-if-false") scanActive(node.alternate, scope, rule, primitive);
        return;
      }

      case "IfStatement": {
        scanActive(node.test, scope, rule, primitive);
        const guard = classifyGuard(node.test, isServerNames);
        if (guard !== "client-if-true") scanActive(node.consequent, scope, rule, primitive);
        if (guard !== "client-if-false") scanActive(node.alternate, scope, rule, primitive);
        return;
      }

      case "BlockStatement": {
        if (!Array.isArray(node.body)) return;
        const inner = new Set(scope);
        collectBlockDeclarations(node.body, inner);
        for (const stmt of node.body) {
          if (isNode(stmt) && stmt.type === "IfStatement") {
            const guard = classifyGuard(stmt.test, isServerNames);
            if (guard === "client-if-false" && endsInEarlyExit(stmt.consequent)) {
              // Everything after `if (isServer) return;` or `if (typeof window === "undefined") return;` is client-only.
              scanActive(stmt.test, inner, rule, primitive);
              scanActive(stmt.consequent, inner, rule, primitive);
              return;
            }
          }
          scanActive(stmt, inner, rule, primitive);
        }
        return;
      }

      case "CatchClause": {
        const inner = new Set(scope);
        collectPatternNames(node.param, inner);
        scanActive(node.body, inner, rule, primitive);
        return;
      }

      case "LabeledStatement":
        scanActive(node.body, scope, rule, primitive);
        return;

      default:
        for (const key of Object.keys(node)) {
          if (key === "type" || key === "start" || key === "end") continue;
          const val = node[key];
          if (Array.isArray(val)) {
            for (const item of val) scanActive(item, scope, rule, primitive);
          } else if (isNode(val)) {
            scanActive(val, scope, rule, primitive);
          }
        }
    }
  };

  // Rule A: scan top-level module statements.
  for (const stmt of program.body) {
    if (isNode(stmt) && stmt.type === "IfStatement") {
      const guard = classifyGuard(stmt.test, isServerNames);
      if (guard === "client-if-false" && endsInEarlyExit(stmt.consequent)) {
        scanActive(stmt.test, topScope, "module-scope");
        break;
      }
    }
    scanActive(stmt, topScope, "module-scope");
  }

  // Rule B: find every `createEffect`/`createRenderEffect`/`createMemo` call
  // anywhere in the module and inspect its first callback's direct body.
  if (solidPrimitives.size > 0 || solidNamespaces.size > 0) {
    const walkAll = (node: unknown, scope: ReadonlySet<string>): void => {
      if (!isNode(node) || node.type.startsWith("TS")) return;

      if (node.type === "CallExpression") {
        const prim = matchSolidPrimitive(node.callee);
        if (prim !== undefined && !hasClientSsrSource(node) && Array.isArray(node.arguments) && node.arguments.length > 0) {
          const first = unwrapParens(node.arguments[0]);
          if (first !== undefined && (first.type === "ArrowFunctionExpression" || first.type === "FunctionExpression")) {
            const fnScope = new Set(scope);
            if (Array.isArray(first.params)) {
              for (const p of first.params) collectPatternNames(p, fnScope);
            }
            if (isNode(first.id)) {
              const fnName = identName(first.id);
              if (fnName !== undefined) fnScope.add(fnName);
            }
            scanActive(first.body, fnScope, "solid-compute", prim);
          }
        }
      }

      let nextScope = scope;
      if (node.type === "BlockStatement" && Array.isArray(node.body)) {
        const inner = new Set(scope);
        collectBlockDeclarations(node.body, inner);
        nextScope = inner;
      } else if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
        const inner = new Set(scope);
        if (Array.isArray(node.params)) {
          for (const p of node.params) collectPatternNames(p, inner);
        }
        nextScope = inner;
      } else if (node.type === "CatchClause") {
        const inner = new Set(scope);
        collectPatternNames(node.param, inner);
        nextScope = inner;
      }

      for (const key of Object.keys(node)) {
        if (key === "type" || key === "start" || key === "end") continue;
        const val = node[key];
        if (Array.isArray(val)) {
          for (const item of val) walkAll(item, nextScope);
        } else if (isNode(val)) {
          walkAll(val, nextScope);
        }
      }
    };
    walkAll(program, topScope);
  }

  return findings;
}
