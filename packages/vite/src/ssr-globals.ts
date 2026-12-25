// Static SSR browser-global checks (GS104) run during the Vite `ssr` transform.
//
// Two deliberately narrow rules keep false positives near zero:
//   Rule A: unguarded read of a browser global at module top-level scope.
//   Rule B: unguarded read directly in the body of the first function passed to
//           `createEffect`, `createRenderEffect`, or `createMemo` imported from `solid-js`.
import { type AstNode, eachChild, identName, isNode, nodesIn, parseModule, TS_VALUE_WRAPPERS } from "./ast.js";

/** How the Vite plugin reports GS104 browser-global reads during SSR transforms. */
export type SsrGlobalsMode = "warn" | "error" | "off";

/** One static SSR browser-global finding. */
export interface SsrGlobalFinding {
  readonly code: "GS104";
  readonly global: string;
  readonly rule: "module-scope" | "solid-compute";
  readonly primitive?: ServerPrimitive;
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
      for (const element of nodesIn(pattern.elements)) collectPatternNames(element, out);
      return;
    case "ObjectPattern":
      for (const property of nodesIn(pattern.properties)) collectPatternNames(property, out);
      return;
    case "Property":
      collectPatternNames(pattern.value, out);
      return;
    case "TSParameterProperty":
      collectPatternNames(pattern.parameter, out);
      return;
  }
}

function collectBlockDeclarations(statements: unknown, out: Set<string>): void {
  for (const stmt of nodesIn(statements)) {
    switch (stmt.type) {
      case "VariableDeclaration":
        for (const declaration of nodesIn(stmt.declarations)) collectPatternNames(declaration.id, out);
        break;
      case "FunctionDeclaration":
      case "ClassDeclaration":
        collectPatternNames(stmt.id, out);
        break;
      case "TSEnumDeclaration":
        if (stmt.declare !== true) collectPatternNames(stmt.id, out);
        break;
      case "ExportNamedDeclaration":
      case "ExportDefaultDeclaration":
        collectBlockDeclarations([stmt.declaration], out);
    }
  }
}

/** Adds the names of `var` declarations at any depth under `node`, without entering functions or classes. */
function collectVars(node: object, out: Set<string>): void {
  eachChild(node, (child) => {
    if (/Function|Class|^TS/.test(child.type)) return;
    if (child.type === "VariableDeclaration" && child.kind === "var") collectBlockDeclarations([child], out);
    collectVars(child, out);
  });
}

/** `scope` plus the names `node` itself introduces for the code inside it. */
function scopeInside(node: AstNode, scope: ReadonlySet<string>): ReadonlySet<string> {
  const names = new Set<string>();
  switch (node.type) {
    case "BlockStatement":
    case "StaticBlock":
      collectBlockDeclarations(node.body, names);
      if (node.type === "StaticBlock") collectVars(node, names);
      break;
    case "ForStatement":
      collectBlockDeclarations([node.init], names);
      break;
    case "ForInStatement":
    case "ForOfStatement":
      collectBlockDeclarations([node.left], names);
      break;
    case "SwitchStatement":
      for (const item of nodesIn(node.cases)) collectBlockDeclarations(item.consequent, names);
      break;
    case "CatchClause":
      collectPatternNames(node.param, names);
      break;
    case "ClassExpression":
      collectPatternNames(node.id, names);
      break;
    case "FunctionExpression":
    case "FunctionDeclaration":
    case "ArrowFunctionExpression":
      if (node.type === "FunctionExpression") collectPatternNames(node.id, names);
      for (const param of nodesIn(node.params)) collectPatternNames(param, names);
      if (isNode(node.body)) collectVars(node.body, names);
      break;
  }
  return names.size === 0 ? scope : new Set([...scope, ...names]);
}

/** Whether `node` is TypeScript that holds no value to check, such as a type. */
const isErased = ({ type }: AstNode): boolean => type.startsWith("TS") && !TS_VALUE_WRAPPERS.has(type);

/** The expression inside any parentheses, casts and non-null assertions. */
function unwrap(node: unknown): AstNode | undefined {
  let cur = isNode(node) ? node : undefined;
  while (cur !== undefined && (cur.type === "ParenthesizedExpression" || TS_VALUE_WRAPPERS.has(cur.type)) && isNode(cur.expression)) {
    cur = cur.expression;
  }
  return cur;
}

/**
 * The outcome of a guard's test that only happens in the browser: true for
 * `!isServer` and `typeof window !== "undefined"`, false for their opposites,
 * and undefined for a test that doesn't tell.
 */
function browserOutcome(test: unknown, isServerNames: ReadonlySet<string>): boolean | undefined {
  const expr = unwrap(test);
  switch (expr?.type) {
    case "Identifier":
      return isServerNames.has(String(expr.name)) ? false : undefined;
    case "UnaryExpression": {
      const inner = expr.operator === "!" ? browserOutcome(expr.argument, isServerNames) : undefined;
      return inner === undefined ? undefined : !inner;
    }
    case "BinaryExpression": {
      const op = String(expr.operator);
      if (!/^[!=]==?$/.test(op)) return undefined;
      const left = unwrap(expr.left);
      const right = unwrap(expr.right);
      const isTypeofBrowser = (n: AstNode | undefined): boolean =>
        n?.type === "UnaryExpression" && n.operator === "typeof" && BROWSER_GLOBALS.has(identName(unwrap(n.argument)) ?? "");
      const isUndefinedLit = (n: AstNode | undefined): boolean => stringVal(n) === "undefined";
      return (isTypeofBrowser(left) && isUndefinedLit(right)) || (isTypeofBrowser(right) && isUndefinedLit(left)) ? op.startsWith("!") : undefined;
    }
    case "LogicalExpression": {
      if (expr.operator === "??") return undefined;
      // A true `&&` means both sides are true, and a false `||` means both are
      // false, so one side is enough. The other outcome needs both to agree.
      const oneSide = expr.operator === "&&";
      const left = browserOutcome(expr.left, isServerNames);
      const right = browserOutcome(expr.right, isServerNames);
      if (left === oneSide || right === oneSide) return oneSide;
      return left === right ? left : undefined;
    }
  }
  return undefined;
}

function endsInEarlyExit(stmt: unknown): boolean {
  if (!isNode(stmt)) return false;
  if (stmt.type === "ReturnStatement" || stmt.type === "ThrowStatement") return true;
  return stmt.type === "BlockStatement" && endsInEarlyExit(nodesIn(stmt.body).at(-1));
}

const hasClientSsrSource = (call: AstNode): boolean =>
  nodesIn(call.arguments)
    .slice(1)
    .some((arg) =>
      nodesIn(unwrap(arg)?.properties).some(
        (prop) => prop.type === "Property" && prop.computed !== true && identName(prop.key) === "ssrSource" && stringVal(unwrap(prop.value)) === "client",
      ),
    );

/**
 * Checks `code` for Rule A (module-scope browser global reads) and Rule B
 * (browser global reads inside the first callback of Solid 2's `createEffect`,
 * `createRenderEffect`, or `createMemo`). Returns any findings in source order.
 */
export function findSsrGlobalReads(code: string, file: string): SsrGlobalFinding[] {
  // Fast skip when no browser global identifier appears anywhere in the text.
  if (![...BROWSER_GLOBALS].some((name) => code.includes(name))) return [];

  const cleanFile = file.split("?")[0] ?? file;
  const program = parseModule(code, file);

  const solidPrimitives = new Map<string, ServerPrimitive>();
  const solidNamespaces = new Set<string>();
  const isServerNames = new Set<string>();
  const topScope = new Set<string>();

  for (const stmt of program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    const source = stmt.source.value;
    for (const spec of stmt.specifiers) {
      const local = spec.local.name;
      topScope.add(local);
      if (spec.type === "ImportNamespaceSpecifier" && source === "solid-js") solidNamespaces.add(local);
      if (spec.type !== "ImportSpecifier") continue;
      const imported = identName(spec.imported);
      if (source === "solid-js" && imported !== undefined && isServerPrimitive(imported)) solidPrimitives.set(local, imported);
      if (source === "@solidjs/web" && imported === "isServer") isServerNames.add(local);
    }
  }
  collectBlockDeclarations(program.body, topScope);
  collectVars(program, topScope);

  const findings: SsrGlobalFinding[] = [];
  const reportedOffsets = new Set<number>();

  const report = ({ start }: AstNode, global: string, primitive: ServerPrimitive | undefined): void => {
    if (reportedOffsets.has(start)) return;
    reportedOffsets.add(start);
    const before = code.slice(0, start);
    const line = before.split("\n").length;
    const column = start - before.lastIndexOf("\n");
    const problem = `gosolid[GS104]: ${cleanFile}:${line}:${column}: browser global "${global}" is read`;
    const at = { code: "GS104", global, line, column } as const;
    findings.push(
      primitive === undefined
        ? {
            ...at,
            rule: "module-scope",
            message: `${problem} at module scope during SSR. Guard it with isServer / typeof ${global} !== "undefined", move it into onSettled(), or load this module with clientOnly(() => import(...)).`,
          }
        : {
            ...at,
            rule: "solid-compute",
            primitive,
            message: `${problem} inside the first function of ${primitive}() (Solid 2 runs it during SSR). Read "${global}" in the second function of createEffect() or inside onSettled().`,
          },
    );
  };

  const matchSolidPrimitive = (expression: unknown): ServerPrimitive | undefined => {
    const callee = unwrap(expression);
    if (callee?.type === "MemberExpression" && callee.computed !== true) {
      const prop = identName(callee.property) ?? "";
      return solidNamespaces.has(identName(unwrap(callee.object)) ?? "") && isServerPrimitive(prop) ? prop : undefined;
    }
    return solidPrimitives.get(identName(callee) ?? "");
  };

  // Walks expressions/statements at the active level (without descending into
  // nested function bodies) to flag unguarded reads of browser globals. They
  // are Rule B's inside the callback of `primitive`, and Rule A's without one.
  const scanActive = (node: unknown, scope: ReadonlySet<string>, primitive?: ServerPrimitive): void => {
    if (!isNode(node) || isErased(node)) return;
    const scan = (child: unknown, inner = scope): void => scanActive(child, inner, primitive);

    switch (node.type) {
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        // Do not descend into nested functions for Rule A / direct Rule B.
        return;

      case "ImportDeclaration":
      case "ExportAllDeclaration":
      case "BreakStatement":
      case "ContinueStatement":
        return;

      case "ExportNamedDeclaration":
        // Specifiers name another module's exports or this module's own bindings, never a global.
        scan(node.declaration);
        return;

      case "Identifier": {
        const n = String(node.name);
        if (BROWSER_GLOBALS.has(n) && !scope.has(n)) report(node, n, primitive);
        return;
      }

      case "UnaryExpression":
        if (node.operator !== "typeof") scan(node.argument);
        return;

      case "MemberExpression":
        scan(node.object);
        if (node.computed === true) scan(node.property);
        return;

      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
        if (node.computed === true) scan(node.key);
        // An instance field's value runs when the class is constructed.
        if (node.type === "Property" || node.static === true) scan(node.value);
        return;

      case "VariableDeclarator":
        scan(node.init);
        return;

      case "AssignmentExpression":
        // Ignore assignment to a local variable; scan RHS and computed/member LHS.
        if (unwrap(node.left)?.type !== "Identifier") scan(node.left);
        scan(node.right);
        return;

      case "LogicalExpression":
        scan(node.left);
        // The right side runs after a true `&&` or a false `||`.
        if (node.operator === "??" || browserOutcome(node.left, isServerNames) !== (node.operator === "&&")) scan(node.right);
        return;

      case "ConditionalExpression":
      case "IfStatement": {
        scan(node.test);
        const browser = browserOutcome(node.test, isServerNames);
        if (browser !== true) scan(node.consequent);
        if (browser !== false) scan(node.alternate);
        return;
      }

      case "Program":
      case "BlockStatement":
      case "StaticBlock": {
        const inner = scopeInside(node, scope);
        for (const stmt of nodesIn(node.body)) {
          if (stmt.type === "IfStatement" && browserOutcome(stmt.test, isServerNames) === false && endsInEarlyExit(stmt.consequent)) {
            // Everything after `if (isServer) return;` or `if (typeof window === "undefined") return;` is client-only.
            scan(stmt.test, inner);
            // At the top level only a throw can exit, and what it reads isn't reported.
            if (node.type !== "Program") scan(stmt.consequent, inner);
            return;
          }
          scan(stmt, inner);
        }
        return;
      }

      case "CatchClause":
      case "LabeledStatement":
        scan(node.body, scopeInside(node, scope));
        return;

      case "SwitchStatement": {
        scan(node.discriminant);
        const inner = scopeInside(node, scope);
        for (const item of nodesIn(node.cases)) scan(item, inner);
        return;
      }

      default: {
        const inner = scopeInside(node, scope);
        eachChild(node, (child) => scan(child, inner));
      }
    }
  };

  // Rule A: scan top-level module statements.
  scanActive(program, topScope);

  // Rule B: find every `createEffect`/`createRenderEffect`/`createMemo` call
  // anywhere in the module and inspect its first callback's direct body.
  if (solidPrimitives.size > 0 || solidNamespaces.size > 0) {
    const walkAll = (node: AstNode, scope: ReadonlySet<string>): void => {
      if (isErased(node)) return;
      if (node.type === "CallExpression") {
        const primitive = matchSolidPrimitive(node.callee);
        const first = unwrap(nodesIn(node.arguments)[0]);
        if (primitive !== undefined && !hasClientSsrSource(node) && (first?.type === "ArrowFunctionExpression" || first?.type === "FunctionExpression")) {
          scanActive(first.body, scopeInside(first, scope), primitive);
        }
      }
      const inner = scopeInside(node, scope);
      eachChild(node, (child) => walkAll(child, inner));
    };
    eachChild(program, (child) => walkAll(child, topScope));
  }

  return findings;
}
