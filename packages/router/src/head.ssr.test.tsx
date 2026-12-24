// The head of a page whose loader answers after the shell, through createServerEntry.
import type { JSX } from "@solidjs/web";
import { Loading } from "solid-js";
import { describe, expect, it } from "vitest";
import { cap, type DataRead, type HeadDescriptor } from "./index.js";
import type { RouteModule } from "./router.js";
import { createServerEntry } from "./server.js";

interface Machine {
  readonly hostname: string;
}
interface Props {
  readonly data: { readonly item: DataRead<Machine> };
}

const read = (props: Props): JSX.Element => <p class="value">{props.data.item.data()?.hostname}</p>;

/** Renders a page with `head` inside `layout`, and gives the HTML before and after its loader answers. */
async function render(head: (props: Props) => HeadDescriptor, options: { readonly layout?: HeadDescriptor; readonly guarded?: boolean; readonly adapted?: boolean } = {}): Promise<{ readonly shell: string; readonly html: string }> {
  const { layout = {}, guarded = true, adapted = false } = options;
  let out = "";
  let shell = "";
  const page: RouteModule = {
    default: guarded ? (props: Props) => <Loading fallback={<p class="loading" />}>{read(props)}</Loading> : read,
    route: { data: { item: adapted ? cap("machine.get", { id: "m1" }, (own) => ({ ...own, data: () => own.data() })) : cap("machine.get", { id: "m1" }) }, head },
  };
  const outer: RouteModule = { default: (props: { readonly children?: JSX.Element }) => <main>{props.children}</main>, route: { head: layout } };
  await new Promise<void>((resolve, reject) => {
    createServerEntry({
      routes: [{ id: "/", path: "/{$}", layouts: [outer], page }],
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve() : reject(error)),
        __goFetch: async () => {
          await new Promise((done) => setTimeout(done, 30));
          shell = out;
          return { hostname: "m1.lab" };
        },
      },
    })({ url: "/", buildId: "b1", views: [{ name: "page", path: "/" }] });
  });
  return { shell, html: out };
}

const titleOf = (html: string): string | undefined => /<title[^>]*>([^<]*)<\/title>/.exec(html)?.[1];

describe("a head that reads a value inside <Loading>", () => {
  it.each([false, true])("writes the page's static tags with the shell, with a read adapter: %s", async (adapted) => {
    const { shell, html } = await render(
      ({ data }) => ({
        title: "Machines",
        meta: [
          { name: "robots", content: "noindex" },
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion
          { name: "description", content: data.item.data()?.hostname as string },
        ],
        links: [{ rel: "stylesheet", href: "/x.css" }],
      }),
      { layout: { titleTemplate: "%s | Acme", meta: [{ name: "description", content: "Acme's fleet" }] }, adapted },
    );
    expect(shell).toContain('class="loading"');
    expect(shell).not.toContain("m1.lab");
    expect(titleOf(shell)).toBe("Machines | Acme");
    expect(shell).toMatch(/<meta[^>]*name="robots"[^>]*data-gosolid-head/);
    expect(shell).toMatch(/<link[^>]*href="\/x\.css"[^>]*data-gosolid-head/);
    // The page has no description yet, so the layout's stands.
    expect(shell.match(/name="description"[^>]*>/g)).toEqual([expect.stringContaining('content="Acme\'s fleet"')]);
    expect(html).toMatch(/class="value"[^>]*>m1\.lab</);
  });

  it("writes the fallback title, else the layout's", async () => {
    const layout = { title: "Acme", titleTemplate: "%s | Acme" };
    expect(titleOf((await render(({ data }) => ({ title: data.item.data()?.hostname ?? "Machine" }), { layout })).shell)).toBe("Machine | Acme");
    // This one reads through the missing value, so its level is left out.
    // oxlint-disable-next-line typescript/no-non-null-assertion
    expect(titleOf((await render(({ data }) => ({ title: data.item.data()!.hostname }), { layout })).shell)).toBe("Acme");
  });

  it("reports the read as pending", async () => {
    const { shell } = await render(({ data }) => ({ title: `${data.item.status()} ${String(data.item.error())}` }));
    expect(titleOf(shell)).toBe("pending undefined");
  });

  it("still waits for a value the page reads outside <Loading>", async () => {
    const { shell, html } = await render(({ data }) => ({ title: data.item.data()?.hostname ?? "Machine" }), { guarded: false });
    expect(shell).toBe("");
    expect(titleOf(html)).toBe("m1.lab");
  });
});
