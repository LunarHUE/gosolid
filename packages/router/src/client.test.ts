// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { routes } from "./fixtures/hydration-app.js";
import type { HeadDescriptor } from "./index.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function ndjson(lines: readonly unknown[]): Response {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

/** Puts the page router.ssr.test.tsx rendered in the document, as hydration.test.ts does. */
function serverPage(): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = readFileSync(join(import.meta.dirname, "fixtures/hydration.html"), "utf8");
  for (const script of container.querySelectorAll("script")) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
    script.remove();
  }
  document.body.append(container);
  const app = container.querySelector<HTMLElement>("#app");
  if (app === null) throw new Error("no #app in the fixture");
  return app;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("hydrateApp", () => {
  it("fails without the element the server rendered into", async () => {
    await expect(hydrateApp({ routes: [] })).rejects.toThrow("no #app to hydrate");
  });

  it("hands the redirects and statuses of the page's loads to onRedirect and onStatus", async () => {
    window.history.replaceState(null, "", "/machines/m1");
    const root = serverPage();
    const fetch = vi.fn<(url: string) => Promise<Response>>(async () => ndjson([{ type: "redirect", location: "/login?next=%2Fmachines%2Fm1" }]));
    vi.stubGlobal("fetch", fetch);
    let restart: (() => void) | undefined;
    const hot = { on: (_event: "gosolid:server-restarted", listener: () => void) => void (restart = listener) };
    const onRedirect = vi.fn<(location: string, path: string) => void>();
    const onStatus = vi.fn<(status: number, path: string) => void>();

    const dispose = await hydrateApp({ routes, root, hot, onRedirect, onStatus });
    await settle();
    expect(fetch).not.toHaveBeenCalled();
    expect(root.querySelector("p.machine")?.textContent).toBe("ada|m1|m1.lab");

    // A dev server restart reloads the page's data, and the session is gone.
    restart?.();
    await settle();
    expect(onRedirect).toHaveBeenCalledExactlyOnceWith("/login?next=%2Fmachines%2Fm1", "/machines/m1");
    expect(window.location.pathname).toBe("/machines/m1");

    fetch.mockImplementation(async () => ndjson([{ type: "status", status: 401 }]));
    restart?.();
    await settle();
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(401, "/machines/m1");
    // The status shows inside the layout, whose frame falls back to its own meta.
    expect(root.textContent).toBe("FleetThe server answered 401.");
    dispose();
  });

  it("sets the title through the app's head", async () => {
    window.history.replaceState(null, "", "/machines/m1");
    const root = serverPage();
    vi.stubGlobal("fetch", vi.fn<(url: string) => Promise<Response>>());
    const dispose = await hydrateApp({ routes, root, head: { titleTemplate: "%s · My App" } });
    await settle();
    expect(document.title).toBe("m1.lab · My App");
    dispose();
  });

  it("keeps the server's repeated head tags when it hydrates", async () => {
    window.history.replaceState(null, "", "/machines/m1");
    const root = serverPage();
    vi.stubGlobal("fetch", vi.fn<(url: string) => Promise<Response>>());
    const head: HeadDescriptor = {
      meta: [{ property: "og:image", content: "/1.png" }, { property: "og:image", content: "/2.png" }],
      links: [{ rel: "alternate", hreflang: "en", href: "/en" }, { rel: "alternate", hreflang: "x-default", href: "/en" }],
    };
    // Solid's server gives repeated tags the same data-dh.
    const server = document.createElement("template");
    server.innerHTML =
      '<meta property="og:image" content="/1.png" data-gosolid-head="" data-dh="meta:property:og:image">' +
      '<meta property="og:image" content="/2.png" data-gosolid-head="" data-dh="meta:property:og:image">' +
      '<link rel="alternate" hreflang="en" href="/en" data-gosolid-head="" data-dh="link:alternate:/en">' +
      '<link rel="alternate" hreflang="x-default" href="/en" data-gosolid-head="" data-dh="link:alternate:/en">';
    document.head.append(server.content);
    const dispose = await hydrateApp({ routes, root, head });
    await settle();
    expect(document.title).toBe("m1.lab");
    const tags = Array.from(document.head.querySelectorAll("[data-gosolid-head]"), (tag) => tag.getAttribute("content") ?? tag.getAttribute("hreflang"));
    expect(tags).toEqual(["/1.png", "/2.png", "en", "x-default"]);
    dispose();
  });
});
