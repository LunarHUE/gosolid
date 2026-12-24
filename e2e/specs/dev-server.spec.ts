// The Vite dev server on apps written for each case, loaded cold: what Go
// renders from the dev ssr.js has to hydrate in the browser.
import { expect, test, type Page } from "@playwright/test";
import { startDevApp, type DevApp } from "../dev-app.ts";

test.describe.configure({ mode: "serial" });

/** Collects what goes wrong in `page`: uncaught errors, console warnings and errors, and its document loads. */
function watch(page: Page): { readonly problems: string[]; readonly documents: string[] } {
  const seen = { problems: [] as string[], documents: [] as string[] };
  page.on("pageerror", (error) => seen.problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") seen.problems.push(message.text());
  });
  page.on("request", (request) => {
    if (request.isNavigationRequest()) seen.documents.push(request.url());
  });
  return seen;
}

const counter = (body: string): string => `import { createSignal, For, Show } from "solid-js";
export default function Page() {
  const [n, setN] = createSignal(0);
  const Button = () => <button onClick={() => setN(n() + 1)}>clicks {n()}</button>;
  return <section>${body}</section>;
}
`;

test.describe("<Show> in a server-rendered page", () => {
  let app: DevApp | undefined;

  const pages = {
    when: `<Show when={true}><button onClick={() => setN(n() + 1)}>clicks {n()}</button></Show>`,
    fallback: `<Show when={false} fallback={<button onClick={() => setN(n() + 1)}>clicks {n()}</button>}>no</Show>`,
    function: `<Show when={"x"}>{(x) => <button title={x()} onClick={() => setN(n() + 1)}>clicks {n()}</button>}</Show>`,
    sibling: `<Show when={true}><p>shown</p></Show><For each={[1]}>{() => <Button />}</For>`,
  };

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    app = await startDevApp(Object.fromEntries(Object.entries(pages).map(([name, body]) => [`src/routes/${name}/page.tsx`, counter(body)])));
  });

  test.afterAll(async () => {
    await app?.stop();
  });

  for (const name of Object.keys(pages)) {
    test(`hydrates: ${name}`, async ({ page }) => {
      test.setTimeout(60_000);
      const seen = watch(page);
      await page.goto(`${app?.vite ?? ""}/${name}`);
      await page.locator("html[data-hydrated=true]").waitFor({ state: "attached" });
      await page.getByRole("button").click();
      await expect(page.getByRole("button")).toHaveText("clicks 1");
      expect(seen.problems).toEqual([]);
    });
  }
});
