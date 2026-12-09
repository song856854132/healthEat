import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/**
 * A fresh throwaway account with a random password. The specs do not delete it (only
 * e2e/profile.spec.ts's Delete account flow does, for its own account), so it stays in the target
 * database; nothing in the repo can log in to it. The username fits
 * USERNAME_PATTERN in @healtheat/shared (lowercase letters, digits, underscore, at most 24 chars).
 */
export function makeAccount(prefix: string) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return {
    username: `${prefix}_${suffix}`.slice(0, 24),
    email: `${prefix}_${suffix}@example.com`,
    password: randomUUID(),
    timezone: "UTC",
  };
}

/**
 * Asserts that `check` keeps passing for `ms`, sampling every 50 ms: for "this must not change"
 * claims, where waiting until an expectation passes would succeed at once.
 */
export async function holdsFor(check: () => Promise<void>, ms = 2_000): Promise<void> {
  const until = Date.now() + ms;
  do {
    await check();
    await new Promise((r) => setTimeout(r, 50));
  } while (Date.now() < until);
}

/**
 * T38: at phone width a stacked table (stack.module.css) shows each row as a labelled list. Checks the
 * row's cells name their columns in order (`labels`), everything in a cell sits in the value column
 * (right of the label, however many children the cell has), the column headers are out of sight but
 * still in the page, and nothing scrolls sideways.
 */
export async function expectStackedRow(row: Locator, labels: string[]): Promise<void> {
  const cells = row.locator(":scope > th, :scope > td");
  await expect(cells).toHaveCount(labels.length);
  const shown = await cells.evaluateAll((els) =>
    els.map((el) => {
      // The label sits in the cell's left padding: every child element starts at or after it.
      const column = el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft);
      return {
        label: el.getAttribute("data-label"),
        drawn: !["none", "normal"].includes(getComputedStyle(el, "::before").content),
        inValueColumn:
          column > el.getBoundingClientRect().left &&
          [...el.children].every((c) => c.getBoundingClientRect().left >= column - 0.5),
      };
    }),
  );
  expect(shown).toEqual(labels.map((label) => ({ label, drawn: true, inValueColumn: true })));
  await expect(row).toHaveCSS("display", "block");
  const table = row.locator("xpath=ancestor::table[1]");
  const head = table.locator("thead");
  await expect(head).toBeAttached();
  expect(await head.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);
  const overflow = await row
    .page()
    .evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await table.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
}

/** T38: on a wide screen a stacked table is a table again, its column headers shown in full. */
export async function expectTableRow(row: Locator): Promise<void> {
  await expect(row).toHaveCSS("display", "table-row");
  const head = row.locator("xpath=ancestor::table[1]").locator("thead");
  await expect(head).toHaveCSS("clip-path", "none");
  expect((await head.boundingBox())!.width).toBeGreaterThan(300);
}

/**
 * T48: every visible text-like form field on the page has a placeholder (the course rubric: "All form
 * elements must have placeholders"). Checkboxes, radios, file pickers and selects show none.
 */
export async function expectPlaceholders(page: Page) {
  const missing = await page
    .locator(
      "input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]):not([type=submit]):not([type=button]), textarea",
    )
    .evaluateAll((els) =>
      els
        .filter(
          (el) =>
            el.checkVisibility({ checkVisibilityCSS: true }) &&
            !(el as HTMLInputElement).placeholder.trim(),
        )
        .map((el) => el.id || el.getAttribute("name") || el.outerHTML.slice(0, 60)),
    );
  expect(missing, "visible form fields without a placeholder").toEqual([]);
}
