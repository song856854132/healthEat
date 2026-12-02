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
      // Running text: paragraphs (but the citation box and the related-links foot) and lists.
      const text =
        ':scope > p:not([class*="citation"]):not([class*="related"]), :scope > ul, :scope > ol';
      const blocks = [...main.querySelectorAll(text)].map((el) => ({
        width: el.getBoundingClientRect().width,
        cap: ch65(el),
      }));
      const style = getComputedStyle(main);
      const column =
        main.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const full = [
        ...main.querySelectorAll(':scope > p[class*="citation"], :scope > p[class*="related"]'),
        ...main.querySelectorAll("table"),
      ].map((el) => el.getBoundingClientRect().width);
      const bodyCap = ch65(main);
      return { blocks, column, full, bodyCap };
    });
    expect(sizes.blocks.length, url).toBeGreaterThan(3);
    for (const b of sizes.blocks) expect(b.width, url).toBeLessThanOrEqual(b.cap + 1);
    // Body text is narrower than the column: the cap is what stops it.
    expect(sizes.bodyCap, url).toBeLessThan(sizes.column);
    // The related-links rule, the citation box and the cookie table keep the whole column.
    expect(sizes.full.length, url).toBeGreaterThan(0);
    for (const w of sizes.full) expect(w, url).toBeGreaterThan(sizes.column - 2);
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

test("an h3 is the body size and keeps the browser's bold", async ({ page }) => {
  // Every h3 the app renders today sits in a page module that sizes it (Home's feed, About), so the
  // global rule is measured on a probe h3 in a page with no module heading styles.
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1, name: "Log in" })).toBeVisible({
    timeout: 30_000,
  });
  const style = await page.evaluate(() => {
    const h3 = document.createElement("h3");
    h3.textContent = "probe";
    document.querySelector("main")!.append(h3);
    const out = {
      size:
        parseFloat(getComputedStyle(h3).fontSize) /
        parseFloat(getComputedStyle(document.documentElement).fontSize),
      weight: getComputedStyle(h3).fontWeight,
    };
    h3.remove();
    return out;
  });
  expect(style).toEqual({ size: 1, weight: "700" });
});
