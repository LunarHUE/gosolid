// The parts of the HTML document GoSolid writes: `<Head>` and `<Scripts>`.
// The server entry renders them inside its document. Both render inside
// `<NoHydration>`, so the browser leaves their tags alone: a root layout
// that renders `<html>` itself with `unsafeHydrateDocument` can import them
// from `@lunarhue/gosolid/router` and hydrate the whole document.
//
// Written with createComponent instead of JSX, like router.ts.
import { Dynamic, HydrationScript, isServer, NoHydration, type JSX } from "@solidjs/web";
import { createComponent, createContext, merge, useContext, type Component } from "solid-js";
import { BUILD_ID_META } from "./internal.js";

/** The assets of one route: its chunks and their CSS. */
export interface RouteAssets {
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
}

/**
 * The browser build as the page links it, which `virtual:gosolid/assets`
 * exports. A production build reads it from the client build's Vite
 * manifest; dev points at Vite's own modules.
 */
export interface ClientAssets {
  /** The browser entry's URL. */
  readonly entry: string;
  /** Module scripts that go before the entry, such as `/@vite/client` in dev. */
  readonly scripts: readonly string[];
  /** The entry's stylesheets. */
  readonly css: readonly string[];
  /** The entry and the chunks it imports. */
  readonly modulepreload: readonly string[];
  /** Each route's own chunks and stylesheets, by route id, beyond the entry's. */
  readonly routes: { readonly [id: string]: RouteAssets };
  /**
   * What each dynamically imported module needs, by its path from the Vite
   * root, for the `lazy()` components a page renders. A module's own chunk
   * comes first in its `modulepreload`. Without it, rendering a `lazy()`
   * component on the server fails.
   */
  readonly modules?: { readonly [path: string]: RouteAssets } | undefined;
}

/**
 * Props of the `Document` a root layout, `src/routes/layout.tsx`, may export.
 * `children` is the app: GoSolid's `<div id="app">`, which the browser
 * hydrates, and `<Scripts />`. Put it in `<body>`.
 */
export interface DocumentProps {
  /** The nonce for application-owned scripts in this response. */
  readonly nonce?: string | undefined;
  readonly children?: JSX.Element;
}

/** What the server entry knows about the page it renders. */
export interface DocumentState {
  readonly nonce?: string | undefined;
  readonly buildId: string;
  readonly assets: ClientAssets;
  /** The ids of the routes the first view shows, for their assets. */
  readonly routes: readonly string[];
}

export const DocumentContext = createContext<DocumentState | undefined>(undefined);

// The browser never has the server's document: it keeps the tags the server wrote.
function useDocument(part: string): DocumentState | undefined {
  const doc = useContext(DocumentContext);
  if (doc === undefined && isServer) throw new Error(`gosolid[GS507]: <${part}> must be inside createServerEntry's document`);
  return doc;
}

// Dynamic's props are generic over the tag.
export function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

export const unique = (items: readonly string[]): string[] => [...new Set(items)];

/** The stylesheets and chunks `<Head>` links: the entry's and the routes'. */
export function headAssets(assets: ClientAssets, ids: readonly string[]): RouteAssets {
  const routes = ids.map((id) => assets.routes[id]);
  return {
    css: unique([...assets.css, ...routes.flatMap((route) => route?.css ?? [])]),
    modulepreload: unique([...assets.modulepreload, ...routes.flatMap((route) => route?.modulepreload ?? [])]),
  };
}

/**
 * The tags GoSolid needs in `<head>`: charset, viewport, the build ID the
 * client checks `/_data` answers against, the CSP nonce if the response has
 * one, for Vite's preloads, Solid's hydration script, the
 * stylesheets of the entry and the route, and a `<link rel="modulepreload">`
 * for each chunk the page will import, so the browser fetches them side by
 * side instead of one import at a time.
 */
export function Head(): JSX.Element {
  return createComponent(NoHydration, {
    get children() {
      const doc = useDocument("Head");
      if (doc === undefined) return undefined;
      const { css, modulepreload } = headAssets(doc.assets, doc.routes);
      return [
        el("meta", { charset: "utf-8" }),
        el("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
        el("meta", { name: BUILD_ID_META, content: doc.buildId }),
        // Vite's preload helper puts this nonce on the chunks it links in the browser.
        ...(doc.nonce ? [el("meta", { property: "csp-nonce", nonce: doc.nonce })] : []),
        createComponent(HydrationScript, doc.nonce ? { nonce: doc.nonce } : {}),
        ...css.map((href) => el("link", { rel: "stylesheet", href })),
        ...modulepreload.map((href) => el("link", { rel: "modulepreload", href, nonce: doc.nonce })),
      ];
    },
  });
}

/** The browser entry's `<script type="module">`, and any script it needs first. */
export function Scripts(): JSX.Element {
  return createComponent(NoHydration, {
    get children() {
      const doc = useDocument("Scripts");
      if (doc === undefined) return undefined;
      return [...doc.assets.scripts, doc.assets.entry].map((src) => el("script", { type: "module", src, nonce: doc.nonce }));
    },
  });
}
