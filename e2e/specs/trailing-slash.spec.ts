import { expect, test } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, signIn, startBasic, type BasicServer } from "../support.ts";

// One Go option decides the spelling for cold loads, server-rendered links,
// hydration and client navigation.
test.skip(process.env["E2E_BASE_URL"] !== undefined, "Starts its own servers, so it needs the local binary.");

let server: BasicServer | undefined;
test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

for (const { policy, bare, slashed, machine } of [
  { policy: "redirect", bare: "/machines", slashed: "/machines", machine: "/machines/m1" },
  { policy: "always", bare: "/machines/", slashed: "/machines/", machine: "/machines/m1/" },
  { policy: "preserve", bare: "/machines", slashed: "/machines/", machine: "/machines/m1" },
]) {
  test(`the ${policy} policy holds from a cold load to Back`, async ({ page, context }) => {
    server = await startBasic(await freePort(), { TRAILING_SLASH: policy });
    const { url } = server;
    await signIn(context, url, "ada");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const data: (string | null)[] = [];
    page.on("request", (request) => {
      const target = new URL(request.url());
      if (target.pathname === "/_data") data.push(target.searchParams.get("path"));
    });

    await page.goto(`${url}/machines?status=online`);
    await expect(page).toHaveURL(`${url}${bare}?status=online`);
    await page.goto(`${url}/machines/?status=online`);
    await expect(page).toHaveURL(`${url}${slashed}?status=online`);
    await hydrated(page);
    // Hydration found the data the server sent under the same path.
    expect(data).toEqual([]);

    await page.goto(`${url}/`);
    await hydrated(page);
    const link = page.getByRole("link", { name: "Open m1" });
    await expect(link).toHaveAttribute("href", machine);
    await markWindow(page);
    await link.click();
    await expect(page).toHaveURL(`${url}${machine}`);
    await expect(page.locator("h1.hostname")).toHaveText("m1.lab.example");
    expect(data).toEqual([machine]);
    await page.goBack();
    await expect(page).toHaveURL(`${url}/`);
    await page.goForward();
    await expect(page).toHaveURL(`${url}${machine}`);
    expect(await hasMark(page)).toBe(true);

    await page.reload();
    await expect(page).toHaveURL(`${url}${machine}`);
    expect(errors).toEqual([]);
  });
}
