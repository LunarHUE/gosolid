// The head of a page whose loaders the shell doesn't wait for otherwise, through createServerEntry.
import type { JSX } from "@solidjs/web";
import { createMemo, Loading, NotReadyError } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { cap, optional, type DataRead, type HeadDescriptor } from "./index.js";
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
  const key = (id: string): ReturnType<typeof cap> => {
    const call = cap("machine.get", { id }, adapter);
    return options.optional === true ? optional(call) : call;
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
