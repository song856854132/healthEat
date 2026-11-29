import { expect, test } from "@playwright/test";
import { makeAccount } from "./helpers";

// T39 (v2 UI design, change list): the reading pages stop running text at about 65 characters a line,
// and headings follow one scale (h2 1.25rem, h3 the body size in bold) wherever a page module does
// not size its own.

test("Privacy and About keep running text to about 65 characters a line on a wide screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const url of ["/privacy", "/about"]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const sizes = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      // 65ch in a block's own font (the lede is larger, so its cap is wider in pixels).
      const ch65 = (el: Element) => {
        const probe = document.createElement("span");
        probe.style.cssText = "position:absolute;visibility:hidden;width:65ch";
        el.appendChild(probe);
        const w = probe.getBoundingClientRect().width;
        probe.remove();
        return w;
      };
      const blocks = [...main.querySelectorAll(":scope > p, :scope > ul")].map((el) => ({
        width: el.getBoundingClientRect().width,
        cap: ch65(el),
      }));
      const style = getComputedStyle(main);
      const column =
        main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const table = main.querySelector("table")?.getBoundingClientRect().width ?? null;
      const bodyCap = ch65(main);
      return { blocks, column, table, bodyCap };
    });
    expect(sizes.blocks.length, url).toBeGreaterThan(3);
    for (const b of sizes.blocks) expect(b.width, url).toBeLessThanOrEqual(b.cap + 1);
    // Body text is narrower than the column: the cap is what stops it.
    expect(sizes.bodyCap, url).toBeLessThan(sizes.column);
    // The privacy page's cookie table still uses the whole column.
    if (sizes.table !== null) expect(sizes.table, url).toBeGreaterThan(sizes.bodyCap);
  }
});

test("headings follow the scale on a page that does not size its own", async ({ page }) => {
  const res = await page.request.post("/api/auth/register", { data: makeAccount("ty") });
  expect(res.status(), await res.text()).toBe(201);
  await page.goto("/profile");
  const h2 = page.getByRole("heading", { level: 2, name: "Account", exact: true });
  await expect(h2).toBeVisible({ timeout: 30_000 });
  const sizes = await page.evaluate(() => {
    const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const h1 = document.querySelector("h1")!;
    const h2 = [...document.querySelectorAll("h2")].find((h) => h.textContent === "Account")!;
    return {
      h1: parseFloat(getComputedStyle(h1).fontSize) / root,
      h2: parseFloat(getComputedStyle(h2).fontSize) / root,
    };
  });
  expect(sizes).toEqual({ h1: 2, h2: 1.25 });
});
