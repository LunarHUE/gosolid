import { generateHydrationScript, renderToString } from "@solidjs/web";
import { createComponent } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ClientOnlyApp, Widget } from "./fixtures/client-only-app.js";
import { clientOnly } from "./index.js";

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
});
