// @vitest-environment jsdom
// Hydrates the page client-only.ssr.test.tsx rendered into
// fixtures/client-only.html, and renders clientOnly() components outside
// hydration, as an SPA navigation does.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hydrate, render } from "@solidjs/web";
import { createComponent, createMemo, createSignal, flush, Errored, merge } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClientOnlyApp, Widget } from "./fixtures/client-only-app.js";
import { HydratedApp } from "./fixtures/hydrated-app.js";
import { ClientOnly, clientOnly, createHydrated, eagerClientComponent, type ClientOnlyComponent } from "./index.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(fixture = "client-only.html"): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = readFileSync(join(import.meta.dirname, "fixtures", fixture), "utf8");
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

  it("createHydrated() and <ClientOnly> keep the server's nodes after them hydrating", async () => {
    const app = serverPage("hydrated.html");
    const main = app.querySelector("main");
    const button = app.querySelector("button");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onClick = vi.fn<() => void>();
    const dispose = hydrate(() => createComponent(HydratedApp, { onClick }), app);
    await settle();

    expect(app.querySelector("main")).toBe(main);
    expect(main?.getAttribute("data-ready")).toBe("true");
    expect(app.textContent).toBe("browser-onlycount");
    expect(app.querySelector("button")).toBe(button);
    button?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
    errors.mockRestore();
    warnings.mockRestore();
    dispose();
  });
});

// The type the generated declaration gives such an import.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const eager = (get: () => unknown) => eagerClientComponent(get) as ClientOnlyComponent<typeof Widget>;

describe("eagerClientComponent", () => {
  it("renders at once, keeps fallback from the component and has preload", async () => {
    const seen: string[][] = [];
    const Chart = eager(() => (props: { readonly label: string }) => {
      seen.push(Object.keys(props));
      return `chart:${props.label}`;
    });
    await expect(Chart.preload()).resolves.toBeUndefined();
    const container = mount();
    const fallback = vi.fn<() => string>(() => "loading");
    const dispose = render(
      () =>
        createComponent(Chart, {
          label: "a",
          get fallback() {
            return fallback();
          },
        }),
      container,
    );
    expect(container.textContent).toBe("chart:a");
    expect(seen).toEqual([["label"]]);
    expect(fallback).not.toHaveBeenCalled();
    dispose();
  });

  it("keeps fallback from the component when it comes from a spread, and keeps props reactive", () => {
    const [props, setProps] = createSignal<{ label: string; fallback?: string }>({ label: "a" });
    let received: object = { fallback: true };
    const Chart = eager(() => (own: { readonly label: string }) => {
      received = own;
      return createMemo(() => `chart:${own.label}`);
    });
    const container = mount();
    const dispose = render(() => createComponent(Chart, merge(props)), container);
    setProps({ label: "b", fallback: "loading" });
    flush();
    expect(container.textContent).toBe("chart:b");
    expect("fallback" in received).toBe(false);
    dispose();
  });

  it("reads a component that an import cycle hasn't initialized yet when it renders", async () => {
    // As the binding of an import does in a cycle, this throws until `ready`.
    let ready = false;
    const Late = eager(() => {
      if (!ready) throw new ReferenceError("Cannot access 'Late' before initialization");
      return Widget;
    });
    await Late.preload();
    ready = true;
    const container = mount();
    const dispose = render(() => createComponent(Late, { label: "w1", fallback: "loading" }), container);
    expect(container.querySelector("p.widget")?.textContent).toBe("widget:w1");
    dispose();
  });

  it("leaves other default exports working", () => {
    const config = { a: 1 };
    expect(eagerClientComponent(() => config)).toBe(config);
    const own = clientOnly(() => Promise.resolve({ default: Widget }));
    expect(eagerClientComponent(() => own)).toBe(own);
    class Editor {
      static readonly kind = "editor";
      constructor(readonly name: string) {}
    }
    const Wrapped = eagerClientComponent(() => Editor);
    expect(new Wrapped("x").name).toBe("x");
    expect(Wrapped.kind).toBe("editor");
    const add = eagerClientComponent(() => (a: number, b: number) => a + b);
    expect(add(1, 2)).toBe(3);
  });
});
