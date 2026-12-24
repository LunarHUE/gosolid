import { generateHydrationScript, renderToString } from "@solidjs/web";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ClientOnlyApp, Widget } from "./fixtures/client-only-app.js";
import { HydratedApp } from "./fixtures/hydrated-app.js";
import { ClientOnly, clientOnly, createHydrated } from "./index.js";

describe("clientOnly on the server", () => {
  it("renders the fallback and never calls the loader", async () => {
    const loader = vi.fn<() => Promise<{ default: typeof Widget }>>(() => Promise.resolve({ default: Widget }));
    const widget = clientOnly(loader);
    const body = renderToString(() => createComponent(ClientOnlyApp, { widget }));
    expect(body).toContain("loading");
    expect(body).not.toContain("widget:");
    await widget.preload();
    expect(loader).not.toHaveBeenCalled();
    await expect(`${generateHydrationScript()}\n<div id="app">${body}</div>\n`).toMatchFileSnapshot("./fixtures/client-only.html");
  });

  it("renders the fallback once the Vite plugin has stripped the loader", () => {
    // What `clientOnly(() => import("./Widget"))` becomes in ssr.js.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion, typescript/no-unsafe-argument
    const widget = (clientOnly as (loader?: unknown) => ReturnType<typeof clientOnly<typeof Widget>>)();
    expect(renderToString(() => createComponent(ClientOnlyApp, { widget }))).toContain("loading");
  });

  it("<ClientOnly> renders fallback on the server and never evaluates children", () => {
    let evaluated = false;
    const html = renderToString(() =>
      createComponent(ClientOnly, {
        fallback: "ssr-fallback",
        get children(): string {
          evaluated = true;
          throw new Error("children must not run on the server");
        },
      }),
    );
    expect(html).toContain("ssr-fallback");
    expect(evaluated).toBe(false);
  });

  it("createHydrated() returns false on the server", () => {
    let value: boolean | undefined;
    renderToString(() => {
      const hydrated = createHydrated();
      value = hydrated();
      return "";
    });
    expect(value).toBe(false);
  });

  it("createHydrated() and <ClientOnly> render the page the client test hydrates", async () => {
    const body = renderToString(() => createComponent(HydratedApp, { onClick: () => {} }));
    expect(body).toContain("loading");
    expect(body).not.toContain("browser-only");
    await expect(`${generateHydrationScript()}\n<div id="app">${body}</div>\n`).toMatchFileSnapshot("./fixtures/hydrated.html");
  });
});
