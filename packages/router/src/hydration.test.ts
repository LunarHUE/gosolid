// @vitest-environment jsdom
// Hydrates the page router.ssr.test.tsx rendered into fixtures/hydration.html,
// as a browser would on a cold load.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hydrate, render } from "@solidjs/web";
import { createComponent, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HydrationApp } from "./fixtures/hydration-app.js";
import { createSharedDataCache } from "./router.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

/** Puts the server's page in the document and runs its scripts, which fill `_$HY`. */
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
  document.body.replaceChildren();
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("hydration", () => {
  it("adopts the server's data and context with zero /_data requests", async () => {
    const app = serverPage();
    const rendered = app.querySelector("p.machine");
    const frame = app.querySelector("h2.frame");
    expect(rendered?.textContent).toBe("ada|m1|m1.lab");
    expect(frame?.textContent).toBe("Machine");

    const fetch = vi.fn<(url: string) => Promise<Response>>();
    const cache = createSharedDataCache({ fetch });
    const dispose = hydrate(() => createComponent(HydrationApp, { cache, path: "/machines/m1" }), app);
    await settle();

    expect(fetch).not.toHaveBeenCalled();
    expect(cache.has("/machines/m1")).toBe(true);
    // The server's element is kept, not rendered again.
    expect(app.querySelector("p.machine")).toBe(rendered);
    expect(app.querySelector("h2.frame")).toBe(frame);
    expect(app.textContent).toBe("Machineada|m1|m1.lab");
    expect(document.title).toBe("m1.lab");
    dispose();
  });

  it("loads from /_data when the page carries no data for the path", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const fetch = vi.fn<(url: string) => Promise<Response>>(() => Promise.reject(new Error("offline")));
    const dispose = render(() => createComponent(HydrationApp, { cache: createSharedDataCache({ fetch }), path: "/machines/m1" }), container);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe("MachineSomething went wrong.");
    dispose();
  });
});
