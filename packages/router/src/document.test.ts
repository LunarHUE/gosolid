// @vitest-environment jsdom
// Hydrates the pages document.ssr.test.tsx rendered with createServerEntry,
// as a browser would on a cold load: #app inside the default document and
// inside a root layout's own Document, and the whole document under
// unsafeHydrateDocument.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { documentRoutes, routes, shellState } from "./fixtures/document-app.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

const blank = document.documentElement;

/** Makes the server's page the document and runs its inline scripts, which fill `_$HY`. */
function serverDocument(file: string): void {
  const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"), "text/html");
  document.replaceChild(document.adoptNode(parsed.documentElement), document.documentElement);
  for (const script of document.querySelectorAll("script:not([src])")) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

const text = (selector: string): string | null | undefined => document.querySelector(selector)?.textContent;

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  shellState.mounts = 0;
  vi.stubGlobal("fetch", vi.fn<(url: string) => Promise<Response>>(() => Promise.reject(new Error("offline"))));
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.replaceChild(blank, document.documentElement);
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe.each([
  { shell: "the default document", file: "document-default.html", lang: "en" },
  { shell: "the root layout's Document", file: "document-custom.html", lang: "fr" },
])("hydrating #app in $shell", ({ file, lang }) => {
  it("keeps the server's document and elements, and makes the root layout live", async () => {
    serverDocument(file);
    const html = document.documentElement;
    const header = document.querySelector("header.top");
    const side = document.querySelector("aside p.about");
    const dispose = await hydrateApp({ routes });
    await settle();

    expect(document.documentElement).toBe(html);
    expect(html.lang).toBe(lang);
    expect(html.dataset["hydrated"]).toBe("true");
    expect(document.querySelector("meta[name=gosolid-build-id]")?.getAttribute("content")).toBe("b1");
    expect(document.querySelector("header.top")).toBe(header);
    expect(document.querySelector("aside p.about")).toBe(side);
    expect(fetch).not.toHaveBeenCalled();
    expect(shellState.mounts).toBe(1);

    document.querySelector<HTMLButtonElement>("button.count")?.click();
    flush();
    expect(text("button.count")).toBe("1");
    dispose();
  });

  it("uses the secondary seed until its bound search changes", async () => {
    serverDocument(file);
    const dispose = await hydrateApp({ routes });
    await settle();
    await shellState.side?.push("/about?q=two&tab=info");
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    await shellState.side?.push("/about?q=three");
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toContain(encodeURIComponent("/about?q=three"));
    dispose();
  });

  it("keeps the root layout mounted while the page view and the secondary view navigate", async () => {
    serverDocument(file);
    const dispose = await hydrateApp({ routes });
    await settle();
    const header = document.querySelector("header.top");
    document.querySelector<HTMLButtonElement>("button.count")?.click();
    flush();

    await shellState.side?.push("/help");
    await settle();
    expect(text("aside")).toBe("help");
    expect(text("main")).toBe("home");

    document.querySelector<HTMLAnchorElement>("header a")?.click();
    await settle();
    expect(window.location.pathname).toBe("/docs/guide");
    expect(text("main")).toBe("docs");

    // The same layout, with its state, and no second copy of it.
    expect(document.querySelector("header.top")).toBe(header);
    expect(text("button.count")).toBe("1");
    expect(document.querySelectorAll("header.top")).toHaveLength(1);
    expect(shellState.mounts).toBe(1);
    dispose();
  });

  it("keeps the page's own elements when a navigation only changes the query", async () => {
    serverDocument(file);
    const dispose = await hydrateApp({ routes });
    await settle();
    const page = document.querySelector("main p.home");
    expect(page).not.toBeNull();

    // As Back or Forward to an entry with a query of its own.
    window.history.pushState({ __idx: 1 }, "", "/?p=/about");
    window.dispatchEvent(new PopStateEvent("popstate", { state: { __idx: 1 } }));
    await settle();
    expect(document.querySelector("main p.home")).toBe(page);
    expect(fetch).not.toHaveBeenCalled();
    dispose();
  });
});

describe("hydrating the whole document with unsafeHydrateDocument", () => {
  it("adopts <html>, <head> and <body>, and binds the root layout's attributes on <html>", async () => {
    serverDocument("document-unsafe.html");
    const html = document.documentElement;
    const body = document.body;
    const meta = document.querySelector("meta[name=gosolid-build-id]");
    const dispose = await hydrateApp({ routes: documentRoutes, unsafeHydrateDocument: true });
    await settle();

    expect(document.documentElement).toBe(html);
    expect(document.body).toBe(body);
    expect(document.querySelector("meta[name=gosolid-build-id]")).toBe(meta);
    expect(html.dataset["hydrated"]).toBe("true");
    expect(html.dataset["theme"]).toBe("dark");
    expect(text("main")).toBe("home");
    expect(shellState.mounts).toBe(1);

    document.querySelector<HTMLButtonElement>("button.theme")?.click();
    flush();
    expect(html.dataset["theme"]).toBe("light");
    dispose();
  });
});
