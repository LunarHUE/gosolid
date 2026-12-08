// @vitest-environment jsdom
// Hydrates the page client-only.ssr.test.tsx rendered into
// fixtures/client-only.html, and renders clientOnly() components outside
// hydration, as an SPA navigation does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hydrate, render } from "@solidjs/web";
import { createComponent, flush, Errored } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientOnlyApp, Widget } from "./fixtures/client-only-app.js";
import { ClientOnly, clientOnly, createHydrated } from "./index.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = readFileSync(join(import.meta.dirname, "fixtures/client-only.html"), "utf8");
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

const mount = (): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  return container;
};

afterEach(() => {
  document.body.replaceChildren();
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("clientOnly", () => {
  it("hydrates the server's fallback, then loads and mounts the component", async () => {
    const app = serverPage();
    const fallback = app.querySelector("p.fallback");
    const title = app.querySelector("h1.title");
    expect(fallback?.textContent).toBe("loading");

    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loader = vi.fn<() => Promise<{ default: typeof Widget }>>(() => Promise.resolve({ default: Widget }));
    const widget = clientOnly(loader);
    // Loaded before hydration, as a preload on hover would.
    await widget.preload();
    const dispose = hydrate(() => createComponent(ClientOnlyApp, { widget }), app);
    // The hydration pass adopts the fallback the server sent.
    expect(app.querySelector("p.fallback")).toBe(fallback);
    expect(app.querySelector("p.widget")).toBeNull();
    await settle();

    expect(app.querySelector("h1.title")).toBe(title);
    expect(app.querySelector("p.fallback")).toBeNull();
    expect(app.querySelector("p.widget")?.textContent).toBe("widget:w1");
    expect(app.textContent).toBe("pagewidget:w1end");
    expect(loader).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    errors.mockRestore();
    warnings.mockRestore();
    dispose();
  });

  it("starts loading at once outside hydration", async () => {
    const container = mount();
    const loader = vi.fn<() => Promise<{ default: typeof Widget }>>(() => Promise.resolve({ default: Widget }));
    const widget = clientOnly(loader);
    const dispose = render(() => createComponent(ClientOnlyApp, { widget }), container);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(container.querySelector("p.fallback")).not.toBeNull();
    await settle();
    expect(container.querySelector("p.widget")?.textContent).toBe("widget:w1");
    dispose();
  });

  it("renders a loaded component without the fallback", async () => {
    const widget = clientOnly(() => Promise.resolve({ default: Widget }));
    await widget.preload();
    const container = mount();
    const dispose = render(() => createComponent(ClientOnlyApp, { widget }), container);
    expect(container.querySelector("p.fallback")).toBeNull();
    expect(container.querySelector("p.widget")?.textContent).toBe("widget:w1");
    dispose();
  });

  it("loads the module once across components", async () => {
    const loader = vi.fn<() => Promise<{ default: typeof Widget }>>(() => Promise.resolve({ default: Widget }));
    const widget = clientOnly(loader);
    await Promise.all([widget.preload(), widget.preload()]);
    const container = mount();
    const dispose = render(() => [createComponent(ClientOnlyApp, { widget }), createComponent(ClientOnlyApp, { widget })], container);
    await settle();
    expect(container.querySelectorAll("p.widget")).toHaveLength(2);
    expect(loader).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("throws a failed import to the nearest error boundary and tries again next time", async () => {
    const loader = vi.fn<() => Promise<{ default: typeof Widget }>>(() => Promise.reject(new Error("chunk gone")));
    const widget = clientOnly(loader);
    const container = mount();
    const dispose = render(
      () =>
        createComponent(Errored, {
          fallback: (error: () => unknown) => {
            const thrown = error();
            return `failed:${thrown instanceof Error ? thrown.message : "?"}`;
          },
          get children() {
            return createComponent(ClientOnlyApp, { widget });
          },
        }),
      container,
    );
    await settle();
    expect(container.textContent).toBe("failed:chunk gone");
    dispose();
    loader.mockImplementation(() => Promise.resolve({ default: Widget }));
    await widget.preload();
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("<ClientOnly> renders children immediately on client navigation without fallback flash", () => {
    const container = mount();
    const dispose = render(
      () =>
        createComponent(ClientOnly, {
          fallback: "loading",
          get children() {
            return "browser-only";
          },
        }),
      container,
    );
    expect(container.textContent).toBe("browser-only");
    dispose();
  });

  it("createHydrated() starts true outside hydration", () => {
    let value: boolean | undefined;
    const container = mount();
    const dispose = render(() => {
      value = createHydrated()();
      return "";
    }, container);
    expect(value).toBe(true);
    dispose();
  });
});
