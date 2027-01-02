// The head of a page whose loaders the shell doesn't wait for otherwise, through createServerEntry.
import { renderToString, useHead, type JSX } from "@solidjs/web";
import { createMemo, Loading, NotReadyError } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { headTags } from "./head.js";
import { call, optional, type DataRead, type HeadDescriptor } from "./index.js";
import type { RouteModule } from "./router.js";
import { createServerEntry } from "./server.js";

interface Machine {
  readonly hostname: string;
}
type Read = DataRead<Machine>;
interface Props {
  readonly data: { readonly a: Read; readonly b: Read };
}
type Adapter = (own: Read) => Read;

interface Options {
  readonly adapter?: Adapter;
  readonly layout?: HeadDescriptor;
  readonly page?: (props: Props) => JSX.Element;
  /** What each key answers, and when. An Error fails it. */
  readonly answers?: { readonly [key: string]: readonly [ms: number, name: string | Error] };
  readonly optional?: boolean;
}

const bad = new Error("down");

const plain: Adapter = (own) => own;
const adapters: { readonly [name: string]: Adapter } = {
  none: plain,
  memo: (own) => {
    const value = createMemo(() => own.data());
    return { ...own, data: value };
  },
  lazy: (own) => {
    const value = createMemo(() => own.data(), { lazy: true });
    return { ...own, data: value };
  },
  // Keeps the first value it gives, right or wrong.
  cached: (own) => {
    let kept: { readonly value: Machine | undefined } | undefined;
    return { ...own, data: () => (kept ??= { value: own.data() }).value };
  },
};

const Body = (props: Props): JSX.Element => (
  <>
    <Loading fallback={<p class="loading-a" />}>
      <p class="a">{props.data.a.data()?.hostname}</p>
    </Loading>
    <Loading fallback={<p class="loading-b" />}>
      <p class="b">{props.data.b.data()?.hostname}</p>
    </Loading>
  </>
);

const Unguarded = (props: Props): JSX.Element => <p class="a">{props.data.a.data()?.hostname}</p>;

/** Renders a page with `head`, and gives its HTML in the order it was written. */
async function render(head: ((props: Props) => HeadDescriptor) | HeadDescriptor | undefined, options: Options = {}): Promise<{ readonly shell: string; readonly html: string; readonly error: unknown }> {
  const { adapter = plain, layout, page = Body, answers = {} } = options;
  const chunks: string[] = [];
  let shell = "";
  const key = (id: string): ReturnType<typeof call> => {
    const machine = call("machine.get", { id }, adapter);
    return options.optional === true ? optional(machine) : machine;
  };
  const route: RouteModule = { default: page, route: { data: { a: key("a"), b: key("b") }, ...(head === undefined ? {} : { head }) } };
  const outer: RouteModule = { default: (props: { readonly children?: JSX.Element }) => <main>{props.children}</main>, ...(layout === undefined ? {} : { route: { head: layout } }) };
  const error = await new Promise<unknown>((resolve) => {
    createServerEntry({
      routes: [{ id: "/", path: "/{$}", layouts: [outer], page: route }],
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          chunks.push(chunk);
          if (shell === "" && chunk.includes("</head>")) shell = chunk;
        },
        __hostDone: resolve,
        __goFetch: async (_view, name) => {
          const [ms, answer] = answers[name] ?? [20, `${name}.lab`];
          await new Promise((done) => setTimeout(done, ms));
          if (answer instanceof Error) throw answer;
          return { hostname: answer };
        },
      },
    })({ url: "/", buildId: "b1", views: [{ name: "page", path: "/" }] });
  });
  return { shell, html: chunks.join(""), error };
}

const tagsOf = (html: string): string[] =>
  (/<head[^>]*>(.*?)<\/head>/s.exec(html)?.[1]?.match(/<(?:title|meta|link)[^>]*>(?:[^<]*<\/title>)?/g) ?? [])
    .filter((tag) => /data-|<title/.test(tag))
    .map((tag) => tag.replace(/ data-(?:dh|gosolid-head)(?:="[^"]*")?/g, ""));
const textOf = (html: string, name: string): string | undefined => new RegExp(`class="${name}"[^>]*>(?:<!--.*?-->)*([^<]*)`).exec(html)?.[1];

const bodyOf = (html: string): string => html.slice(html.indexOf("</head>"));

const acme: HeadDescriptor = { title: "Acme", titleTemplate: "%s | Acme", meta: [{ name: "author", content: "Acme" }] };

describe("a head that reads what the page reads inside <Loading>", () => {
  it.each(Object.keys(adapters))("sends every tag with its loaded value in the shell, through the adapter: %s", async (name) => {
    const { shell, html, error } = await render(
      ({ data }) => ({
        title: data.a.data()?.hostname ?? "Fallback",
        meta: [
          { name: "robots", content: "noindex" },
          { name: "description", content: `About ${data.b.data()?.hostname}` },
        ],
        links: [{ rel: "canonical", href: `https://acme.test/${data.a.data()?.hostname}` }],
      }),
      { layout: acme, answers: { a: [10, "a.lab"], b: [40, "b.lab"] }, ...(adapters[name] === undefined ? {} : { adapter: adapters[name] }) },
    );
    expect(error).toBeUndefined();
    const tags = tagsOf(shell);
    expect(tags).toHaveLength(5);
    expect(new Set(tags)).toEqual(new Set([
      '<link rel="canonical" href="https://acme.test/a.lab">',
      '<meta name="author" content="Acme">',
      '<meta name="description" content="About b.lab">',
      '<meta name="robots" content="noindex">',
      "<title>a.lab | Acme</title>",
    ]));
    expect([textOf(html, "a"), textOf(html, "b")]).toEqual(["a.lab", "b.lab"]);
    expect(html).not.toMatch(/undefined|Fallback/);
  });

  it("sends a title that is only the loaded value", async () => {
    // oxlint-disable-next-line typescript/no-non-null-assertion
    const { shell } = await render(({ data }) => ({ title: data.a.data()!.hostname }));
    expect(tagsOf(shell)).toEqual(["<title>a.lab</title>"]);
  });

  it("waits when only the head reads the key", async () => {
    const { shell } = await render(({ data }) => ({ title: `${data.a.data()?.hostname} ${data.a.status()}` }), { page: () => <p /> });
    expect(tagsOf(shell)).toEqual(["<title>a.lab success</title>"]);
  });

  it("still streams a loader the head doesn't read", async () => {
    const { shell, html } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? "" }), { answers: { b: [150, "b.lab"] } });
    expect(tagsOf(shell)).toEqual(["<title>a.lab</title>"]);
    expect(textOf(shell, "a")).toBe("a.lab");
    expect(shell).toContain('class="loading-b"');
    expect(shell).not.toContain("b.lab");
    expect(textOf(html, "b")).toBe("b.lab");
  });

  it("doesn't hold the shell for a head that reads no data", async () => {
    const { shell, html } = await render(() => ({ title: "Machines" }));
    expect(tagsOf(shell)).toEqual(["<title>Machines</title>"]);
    expect(shell).toContain('class="loading-a"');
    expect(textOf(html, "a")).toBe("a.lab");
  });

  it("adds no tag, hydration data or id of its own", async () => {
    const bare = await render(undefined, { page: Unguarded });
    const read = await render(({ data }) => (data.a.data(), {}), { page: Unguarded });
    expect(tagsOf(read.html)).toEqual([]);
    expect(bodyOf(read.html)).toBe(bodyOf(bare.html));
  });
});

// Rejects for `a` once it has the value.
const rejecting: Adapter = (own) => {
  const value = createMemo(async () => {
    const got = own.data();
    await Promise.resolve();
    if (got?.hostname === "a.lab") throw bad;
    return got;
  });
  return { ...own, data: value };
};

describe("repeated tags", () => {
  it("sends every one of the page's, in order, and none of the layout's they replace", async () => {
    const { shell } = await render(
      {
        meta: [
          { name: "description", content: "default" },
          { property: "og:title", content: "default" },
          { property: "og:image", content: "/1.png" },
          { property: "og:image:width", content: "1200" },
          { property: "og:image", content: "/2.png" },
          { property: "og:image:width", content: "600" },
          { name: "description", content: "page" },
          { property: "og:title", content: "page" },
        ],
        links: [{ rel: "alternate", hreflang: "en", href: "/en" }, { rel: "alternate", hreflang: "de", href: "/de" }, { rel: "alternate", hreflang: "x-default", href: "/en" }],
      },
      { layout: { meta: [{ property: "og:image", content: "/0.png" }] } },
    );
    // Solid writes links before meta tags.
    expect(tagsOf(shell)).toEqual([
      '<link rel="alternate" hreflang="en" href="/en">',
      '<link rel="alternate" hreflang="de" href="/de">',
      '<link rel="alternate" hreflang="x-default" href="/en">',
      '<meta property="og:image" content="/1.png">',
      '<meta property="og:image:width" content="1200">',
      '<meta property="og:image" content="/2.png">',
      '<meta property="og:image:width" content="600">',
      '<meta name="description" content="page">',
      '<meta property="og:title" content="page">',
    ]);
  });
});

describe("a head whose data fails", () => {
  it("waits for a required key, and the shell shows its failure", async () => {
    const { shell, error } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? "Fallback" }), { layout: acme, answers: { a: [20, bad] } });
    expect(error).toBeUndefined();
    expect(shell).toContain("loader_failed");
    expect(tagsOf(shell).filter((tag) => tag.startsWith("<title"))).toHaveLength(1);
    expect(shell).not.toContain("Fallback");
  });

  it("falls back for an optional key", async () => {
    const { shell } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? `Down: ${data.a.error()?.message}` }), { optional: true, answers: { a: [20, bad] } });
    expect(tagsOf(shell)).toEqual(["<title>Down: gosolid[GS601]: loader_failed</title>"]);
  });

  it("keeps its tags when another key fails after the shell", async () => {
    const { shell, html, error } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? "" }), { answers: { b: [150, bad] } });
    expect(error).toBeUndefined();
    expect(tagsOf(shell)).toEqual(["<title>a.lab</title>"]);
    expect(html).toContain('class="loading-b"');
  });

  it("waits for the next key after an adapter's promise rejects", async () => {
    const { shell, error } = await render(
      ({ data }) => {
        let title: string;
        try {
          title = data.a.data()?.hostname ?? "";
        } catch (caught) {
          if (caught !== bad) throw caught;
          title = `${data.b.data()?.hostname} only`;
        }
        return { title };
      },
      { adapter: rejecting, page: () => <p />, answers: { b: [60, "b.lab"] } },
    );
    expect(error).toBeUndefined();
    expect(tagsOf(shell)).toEqual(["<title>b.lab only</title>"]);
  });

  it("fails the render for an error in head, and logs one from after its data lands", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const early = await render(() => {
      throw bad;
    });
    expect(early).toEqual({ shell: "", html: "", error: bad });
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining("gosolid"), bad);
    const late = await render(({ data }) => {
      data.a.data();
      throw bad;
    });
    expect(late.error).toBeUndefined();
    expect(textOf(late.shell, "a")).toBe("a.lab");
    expect(log.mock.calls.filter(([message]) => String(message).startsWith("gosolid:"))).toEqual([[expect.stringContaining("head threw"), bad]]);
    log.mockRestore();
  });

  it("doesn't wait for a read left to the client", async () => {
    const never = Object.assign(new Promise<never>(() => {}), { $clientHole: true });
    const adapter: Adapter = (own) => ({
      ...own,
      data: () => {
        own.data();
        throw new NotReadyError(never);
      },
    });
    const { shell, html, error } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? "" }), { adapter });
    expect(error).toBeUndefined();
    expect(shell).toContain('<div id="app">');
    expect(html).toContain('class="loading-a"');
  });
});

// `optional()` page content that doesn't need the key, beside a head that does.
const Guarded = (props: Props): JSX.Element => (
  <>
    <Loading fallback={<p class="loading-a" />}>
      <p class="a">{props.data.a.data()?.hostname ?? "unavailable"}</p>
    </Loading>
    <Loading fallback={<p class="loading-b" />}>
      <p class="b">{props.data.b.data()?.hostname ?? "unavailable"}</p>
    </Loading>
  </>
);
// oxlint-disable-next-line typescript/no-non-null-assertion
const unguardedHead = ({ data }: Props): HeadDescriptor => ({ title: data.a.data()!.hostname });

/** The errors the router logged itself. */
const logged = (log: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } }): unknown[] =>
  log.mock.calls.filter(([message]) => String(message).startsWith("gosolid:")).map(([, error]) => error);

describe("a head that throws once a loader it waited for fails", () => {
  it.each(Object.keys(adapters))("keeps the page, logs the error and leaves the tags out, through the adapter: %s", async (name) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { shell, html, error } = await render(unguardedHead, { optional: true, layout: acme, page: Guarded, answers: { a: [40, bad] }, ...(adapters[name] === undefined ? {} : { adapter: adapters[name] }) });
    expect(error).toBeUndefined();
    expect(tagsOf(shell)).toEqual([]);
    expect([textOf(html, "a"), textOf(html, "b")]).toEqual(["unavailable", "b.lab"]);
    expect(logged(log)).toEqual([expect.any(TypeError)]);
    log.mockRestore();
  });

  it.each([
    ["before", 10],
    ["after", 70],
  ])("keeps the page when a key it doesn't read fails %s it", async (_when, ms) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { html, error } = await render(unguardedHead, { optional: true, page: Guarded, answers: { a: [40, bad], b: [ms, bad] } });
    expect(error).toBeUndefined();
    expect([textOf(html, "a"), textOf(html, "b")]).toEqual(["unavailable", "unavailable"]);
    expect(logged(log)).toEqual([expect.any(TypeError)]);
    log.mockRestore();
  });

  it("keeps the page when its data is in and another key's failure starts the render over", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { html, error } = await render(
      ({ data }) => {
        data.a.data();
        data.b.data();
        throw bad;
      },
      { optional: true, page: Guarded, answers: { a: [10, "a.lab"], b: [40, bad] } },
    );
    expect(error).toBeUndefined();
    expect([textOf(html, "a"), textOf(html, "b")]).toEqual(["a.lab", "unavailable"]);
    expect(logged(log)).toEqual([bad]);
    log.mockRestore();
  });

  it("shows a required key's failure, whose head never runs again", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { shell, error } = await render(unguardedHead, { page: Guarded, answers: { a: [40, bad] } });
    expect(error).toBeUndefined();
    expect(shell).toContain("loader_failed");
    expect(tagsOf(shell).filter((tag) => tag.startsWith("<title"))).toHaveLength(1);
    expect(logged(log)).toEqual([]);
    log.mockRestore();
  });

  it("shows a failure of a required key the head doesn't read while the shell is held", async () => {
    const { shell, error } = await render(({ data }) => ({ title: data.a.data()?.hostname ?? "" }), { answers: { a: [60, "a.lab"], b: [10, bad] } });
    expect(error).toBeUndefined();
    expect(shell).toContain("loader_failed");
    expect(shell).not.toContain("a.lab");
  });

  it("still fails the render for a head that throws without waiting, in the next request too", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await render(unguardedHead, { optional: true, page: Guarded, answers: { a: [20, bad] } });
    log.mockClear();
    const { html, error } = await render(
      () => {
        throw bad;
      },
      { optional: true, page: Guarded, answers: { a: [20, bad] } },
    );
    expect({ html, error }).toEqual({ html: "", error: bad });
    expect(logged(log)).toEqual([]);
    log.mockRestore();
  });

  it("leaves an error in the page itself to the error view, and logs only the head's", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const inPage = new Error("page");
    const page = (props: Props): JSX.Element => {
      if (props.data.a.data() === undefined) throw inPage;
      return <p />;
    };
    const answers = { a: [20, bad] } as const;
    const seen = await render(unguardedHead, { optional: true, page, answers });
    const bare = await render(undefined, { optional: true, page, answers });
    expect(seen.error).toBe(bare.error);
    expect(bodyOf(seen.html)).toBe(bodyOf(bare.html));
    expect(logged(log)).toEqual([expect.any(TypeError)]);
    log.mockRestore();
  });
});

const Tags = (props: { readonly title: string }): JSX.Element => {
  useHead(() => headTags({ title: props.title }));
  return <p />;
};

// applyHead reads these attributes to put the document's own title back.
describe("the document's own <title> under a route's", () => {
  it("stays in data-dhf", () => {
    const html = renderToString(() => (
      <html>
        <head>
          <title>{'Acme & "Co"'}</title>
        </head>
        <body>
          <Tags title="Reports" />
        </body>
      </html>
    ));
    expect(/<title[^>]*>[^<]*<\/title>/.exec(html)?.[0]).toMatch(/^<title(?= )(?=[^>]* data-dh="title")(?=[^>]* data-dhf="Acme &amp; &quot;Co&quot;")[^>]*>Reports<\/title>$/);
  });

  it("has no data-dhf when the document has none", () => {
    const html = renderToString(() => (
      <html>
        <head />
        <body>
          <Tags title="Reports" />
        </body>
      </html>
    ));
    expect(html).toContain('<title data-dh="title">Reports</title>');
  });
});
