import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
// From source, not "@healtheat/shared": the preview's Playwright job runs only `npm ci`, so the
// package's dist/ is not built there. Playwright compiles the TypeScript itself.
import {
  FoodDetailsResponse,
  FoodSearchResponse,
  LogEntryCreated,
  UserAllergensResponse,
} from "../packages/shared/src/index";
import type { LocalStats } from "../packages/shared/src/index";
import { randomUUID } from "node:crypto";
import { mockSession } from "./role-mocks";
import { expectPlaceholders } from "./helpers";

// Lane B (T24): /search?q=&dataType=&page= and /details/[fdcId] in a real browser. The first spec goes
// through the real stack to USDA FoodData Central (the rubric requires Search and Details to hit a
// remote API); the rest answer /api/foods/* from mocks so paging, the cached label and the error
// states are deterministic. Every mock is parsed with the shared schema, so it cannot drift from the
// API contract.

/** A throwaway account (USERNAME_PATTERN: lowercase letters, digits, underscore, at most 24). */
function makeAccount(prefix: string) {
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return {
    username: `${prefix}_${suffix}`.slice(0, 24),
    email: `${prefix}_${suffix}@example.com`,
    password: randomUUID(),
    timezone: "UTC",
  };
}

test("search USDA, open a result, and log it once signed in", async ({ page }) => {
  await page.goto("/search");
  await page.getByRole("searchbox", { name: "Food" }).fill("cheddar cheese");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/search\?q=cheddar\+cheese$/, { timeout: 30_000 });

  const first = page.getByTestId("search-result").first();
  const error = page.getByTestId("search-error");
  await expect(first.or(error)).toBeVisible({ timeout: 30_000 });
  // The local stack (BASE_URL unset) has no USDA key and shares api.data.gov's DEMO_KEY, a few
  // requests an hour; when that is spent, say so instead of failing. Against a deployment (CI sets
  // BASE_URL to the preview, which has USDA_API_KEY) an unavailable USDA still fails the spec.
  const unavailable = await error.isVisible();
  test.skip(
    unavailable && !process.env.BASE_URL,
    "USDA unavailable on the local stack (DEMO_KEY quota spent); run against a preview",
  );
  await expect(first).toBeVisible();
  await expect(page.getByTestId("search-summary")).toContainText("for “cheddar cheese”");
  const name = (await first.getByRole("link").first().textContent())?.trim() ?? "";
  expect(name.length).toBeGreaterThan(0);

  await first.getByRole("link").first().click();
  await expect(page).toHaveURL(/\/details\/\d+$/, { timeout: 30_000 });
  await expect(page.getByTestId("food-title")).toHaveText(name, { timeout: 30_000 });
  await expect(page.getByTestId("nutrients")).toBeVisible();

  // Signed out: the form is there, and submitting asks for identity.
  await page.locator("#log").getByRole("button").click();
  await expect(page.getByTestId("log-signed-out")).toBeVisible({ timeout: 30_000 });

  // Signed in (page.request shares the tab's cookies), the same button writes the entry.
  const reg = await page.request.post("/api/auth/register", { data: makeAccount("srch") });
  expect(reg.status(), await reg.text()).toBe(201);
  await page.locator("#log").getByRole("button").click();
  await expect(page.getByTestId("log-done")).toContainText("Logged", { timeout: 30_000 });

  // Back returns to the same search: the URL carried it.
  await page.goBack();
  await expect(page).toHaveURL(/\/search\?q=cheddar\+cheese$/);
  await expect(page.getByRole("searchbox", { name: "Food" })).toHaveValue("cheddar cheese");
});

// ---- mocked API ---------------------------------------------------------------------------------

const FETCHED_AT = "2026-11-10T12:00:00.000Z";

function food(fdcId: number, description: string) {
  return {
    fdcId,
    description,
    dataType: "Branded",
    brandOwner: "Test Dairy Co",
    ingredientsText: "MILK, SALT, CULTURES, ENZYMES",
    nutrients: [
      { nutrientId: 1008, name: "Energy", unit: "kcal", amountPer100g: 404 },
      { nutrientId: 1003, name: "Protein", unit: "g", amountPer100g: 22.9 },
      { nutrientId: 1004, name: "Total lipid (fat)", unit: "g", amountPer100g: 33.3 },
      { nutrientId: 1005, name: "Carbohydrate, by difference", unit: "g", amountPer100g: 3.09 },
    ],
  };
}

function searchPage(q: string, page: number, opts: { dataType?: string; cached?: boolean } = {}) {
  return FoodSearchResponse.parse({
    query: q,
    dataType: opts.dataType ?? null,
    page,
    pageSize: 25,
    totalPages: 3,
    totalHits: 60,
    foods: [food(1000 + page, `${q} result on page ${page}`)],
    cached: opts.cached ?? false,
    fetchedAt: FETCHED_AT,
  });
}

const NO_STATS: LocalStats = {
  logCount7d: 0,
  memberCount7d: 0,
  publicLoggers: null,
  myGrams7d: null,
};

function details(opts: { cached?: boolean; localStats?: LocalStats } = {}) {
  return FoodDetailsResponse.parse({
    ...food(2001, "Mock cheddar"),
    servingSizes: [{ label: "1 slice (28 g)", grams: 28 }],
    allergens: [
      {
        key: "milk",
        displayName: "Milk",
        tier: "allergy",
        matchKind: "ingredient",
        matchedSynonym: "milk",
      },
      {
        key: "lactose",
        displayName: "Lactose",
        tier: "sensitivity",
        matchKind: "description",
        matchedSynonym: "cheddar",
      },
    ],
    cached: opts.cached ?? false,
    fetchedAt: FETCHED_AT,
    localStats: opts.localStats ?? NO_STATS,
  });
}

/** The h2 headings of Details, in page order. */
function sectionOrder(page: Page) {
  return page.locator("article h2").allTextContents();
}

/** Answers GET /api/foods/search from searchPage() and records each request's query string. */
async function mockSearch(page: Page, opts: { cached?: boolean } = {}) {
  const seen: URLSearchParams[] = [];
  await page.route("**/api/foods/search?*", (route) => {
    const sp = new URL(route.request().url()).searchParams;
    seen.push(sp);
    const dataType = sp.get("dataType") ?? undefined;
    return route.fulfill({
      json: searchPage(sp.get("q") ?? "", Number(sp.get("page") ?? 1), { ...opts, dataType }),
    });
  });
  return seen;
}

test("the query, data type and page live in the URL", async ({ page }) => {
  const seen = await mockSearch(page);
  await page.goto("/search");
  await expectPlaceholders(page); // T48
  await page.getByRole("searchbox", { name: "Food" }).fill("  aged   cheddar ");
  await page.getByLabel("Data type").selectOption("Branded");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByTestId("search-summary")).toContainText("page 1 of 3");
  await expect(page).toHaveURL(/\/search\?q=aged\+cheddar&dataType=Branded$/);
  expect(seen.at(-1)?.get("q")).toBe("aged cheddar");
  expect(seen.at(-1)?.get("dataType")).toBe("Branded");

  await page.getByRole("link", { name: "Next →" }).click();
  await expect(page).toHaveURL(/\/search\?q=aged\+cheddar&dataType=Branded&page=2$/);
  await expect(page.getByTestId("search-result")).toContainText("result on page 2");
  expect(seen.at(-1)?.get("page")).toBe("2");

  // A reload, or the link opened elsewhere, shows the same page.
  await page.reload();
  await expect(page.getByTestId("search-result")).toContainText("result on page 2");
  await expect(page.getByLabel("Data type")).toHaveValue("Branded");

  await page.goBack();
  await expect(page.getByTestId("search-result")).toContainText("result on page 1");

  // A new search drops the data type when "All" is picked, and starts again at page 1.
  await page.getByRole("searchbox", { name: "Food" }).fill("gouda");
  await page.getByLabel("Data type").selectOption("");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/\/search\?q=gouda$/);
  await page.goBack();
  await expect(page.getByRole("searchbox", { name: "Food" })).toHaveValue("aged cheddar");

  // A hand-edited URL with a bad page or type still searches (page 1, all types).
  await page.goto("/search?q=cheddar&page=abc&dataType=Nope");
  await expect(page.getByTestId("search-summary")).toContainText("page 1 of 3");
  expect(seen.at(-1)?.get("page")).toBe("1");
  expect(seen.at(-1)?.has("dataType")).toBe(false);
});

test("a cached search page and a cached food say so", async ({ page }) => {
  await mockSearch(page, { cached: true });
  await page.route("**/api/foods/2001", (route) =>
    route.fulfill({ json: details({ cached: true }) }),
  );
  await page.goto("/search?q=cheddar");
  await expect(page.getByTestId("cached-note")).toContainText("Nov 10, 2026");
  await page.goto("/details/2001");
  await expect(page.getByTestId("food-title")).toHaveText("Mock cheddar");
  await expect(page.getByTestId("cached-note")).toBeVisible();
});

test("USDA unavailable shows the message and Try again searches again", async ({ page }) => {
  let failing = true;
  await page.route("**/api/foods/search?*", (route) => {
    if (failing) {
      return route.fulfill({
        status: 503,
        json: {
          error: "usda_unavailable",
          details: "USDA is unavailable right now, try again in a few minutes",
        },
      });
    }
    return route.fulfill({ json: searchPage("cheddar", 1) });
  });
  await page.goto("/search?q=cheddar");
  await expect(page.getByTestId("search-error")).toContainText(
    "USDA is unavailable right now, try again in a few minutes.",
  );
  failing = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("search-result")).toHaveCount(1);
});

test("no results says so", async ({ page }) => {
  await page.route("**/api/foods/search?*", (route) =>
    route.fulfill({
      json: FoodSearchResponse.parse({
        ...searchPage("zzzz", 1),
        foods: [],
        totalHits: 0,
        totalPages: 0,
      }),
    }),
  );
  await page.goto("/search?q=zzzz");
  await expect(page.getByTestId("search-empty")).toContainText("No foods match “zzzz”");
});

test("details: allergens, portions and a hard alert when logging", async ({ page }) => {
  await page.route("**/api/foods/2001", (route) => route.fulfill({ json: details() }));
  let posted: unknown;
  await page.route("**/api/users/me/logs", (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: LogEntryCreated.parse({
        entry: {
          id: "6560f0f0f0f0f0f0f0f0f0f0",
          date: "2026-11-17",
          meal: "lunch",
          fdcId: 2001,
          description: "Mock cheddar",
          grams: 56,
          source: "search",
          confidence: 1,
          createdAt: FETCHED_AT,
        },
        alerts: [details().allergens[0]],
      }),
    });
  });
  await page.goto("/details/2001");
  await expect(page.getByTestId("food-title")).toHaveText("Mock cheddar");

  const chips = page.getByTestId("allergens");
  await expect(chips).toContainText("Milk");
  await expect(chips).toContainText("allergy");
  await expect(chips).toContainText("Lactose");
  await expect(chips).toContainText("food-category estimate");
  await expect(page.getByTestId("ingredients")).toHaveText("MILK, SALT, CULTURES, ENZYMES");
  // A visitor reads what the food is before the form; only a member gets the form first.
  expect(await sectionOrder(page)).toEqual([
    "Allergens detected",
    "Log this food",
    "Nutrients",
    "Ingredients",
    "On healthEat",
  ]);
  await expect(page.getByTestId("avoid-warning")).toHaveCount(0);
  await expect(page.getByTestId("local-week")).toHaveText(
    "Nobody has logged this food in the last 7 days.",
  );
  await expect(page.getByTestId("local-mine")).toHaveCount(0);

  // The label serving is the starting portion: 28 g of 404 kcal/100 g is 113 kcal.
  const table = page.getByTestId("nutrients");
  await expect(table.getByRole("columnheader", { name: "Per 28 g" })).toBeVisible();
  await expect(table.getByRole("row", { name: /Energy/ })).toContainText("113 kcal");

  await page.getByRole("combobox", { name: "Portion" }).selectOption({ label: "Other amount…" });
  await page.getByLabel("Grams").fill("56");
  await expect(table.getByRole("columnheader", { name: "Per 56 g" })).toBeVisible();
  await expect(table.getByRole("row", { name: /Energy/ })).toContainText("226 kcal");

  await page.getByLabel("Meal").selectOption("lunch");
  await page.getByRole("button", { name: "Log 56 g" }).click();
  await expect(page.getByTestId("log-alert")).toContainText("Contains Milk");
  await expect(page.getByTestId("log-done")).toHaveText(
    "Logged 56 g to lunch on 2026-11-17. See the day log",
  );
  await expect(
    page.getByTestId("log-done").getByRole("link", { name: "See the day log" }),
  ).toHaveAttribute("href", "/log/2026-11-17");
  expect(posted).toEqual({ fdcId: 2001, grams: 56, meal: "lunch", requestId: expect.any(String) });
});

// v2 UI design (T36): a member gets the log form first, warned before "Log" about an allergen they
// avoid; after logging, the API's own alert takes that place and the week's numbers are read again.
test("details for a member: the form first, the avoided allergen above Log, and this week's numbers", async ({
  page,
}) => {
  const reg = await page.request.post("/api/auth/register", { data: makeAccount("mem") });
  expect(reg.status(), await reg.text()).toBe(201);
  await page.route("**/api/users/me/allergens", (route) =>
    route.fulfill({
      json: UserAllergensResponse.parse({
        allergens: [
          { key: "milk", displayName: "Milk", mode: "avoid", weeklyThreshold: null },
          { key: "lactose", displayName: "Lactose", mode: "track", weeklyThreshold: 3 },
        ],
      }),
    }),
  );
  // After the first log the API counts it (dev mode may read the food twice on load, so a read
  // counter would not do).
  let logged = false;
  await page.route("**/api/foods/2001", (route) => {
    return route.fulfill({
      json: details({
        localStats: {
          logCount7d: logged ? 4 : 3,
          memberCount7d: 2,
          publicLoggers: ["dana_rd", "sam_k"],
          myGrams7d: logged ? 84 : 28,
        },
      }),
    });
  });
  let alerts: unknown[] = [];
  let answer: "created" | "lost" | "signedOut" = "created";
  await page.route("**/api/users/me/logs", (route) => {
    if (answer === "lost") return route.abort("failed");
    if (answer === "signedOut")
      return route.fulfill({
        status: 401,
        json: { error: "unauthenticated", message: "Log in first." },
      });
    logged = true;
    return route.fulfill({
      status: 201,
      json: LogEntryCreated.parse({
        entry: {
          id: "6560f0f0f0f0f0f0f0f0f0f1",
          date: "2026-11-17",
          meal: "lunch",
          fdcId: 2001,
          description: "Mock cheddar",
          grams: 28,
          source: "search",
          confidence: 1,
          createdAt: FETCHED_AT,
        },
        alerts,
      }),
    });
  });

  await page.goto("/details/2001");
  await expect(page.getByTestId("food-title")).toHaveText("Mock cheddar", { timeout: 30_000 });
  // Only the avoided allergen is named; Lactose is tracked, not avoided.
  const warning = page.getByTestId("avoid-warning");
  await expect(warning).toHaveText("Contains Milk, which you avoid.");
  expect(await sectionOrder(page)).toEqual([
    "Log this food",
    "Nutrients",
    "Allergens detected",
    "Ingredients",
    "On healthEat",
  ]);
  // The warning sits inside the form's section, above the Log button.
  const logSection = page.locator("section", { has: page.locator("#portion-heading") });
  await expect(logSection.getByTestId("avoid-warning")).toBeVisible();
  const warnBox = await warning.boundingBox();
  const logBox = await page.getByRole("button", { name: "Log 28 g" }).boundingBox();
  expect(warnBox && logBox && warnBox.y < logBox.y).toBe(true);
  // A screen reader reaching Log hears it too.
  await expect(page.getByRole("button", { name: "Log 28 g" })).toHaveAccessibleDescription(
    "Contains Milk, which you avoid.",
  );

  await expect(page.getByTestId("local-week")).toHaveText(
    "Logged 3 times in the last 7 days by 2 members.",
  );
  await expect(page.getByTestId("local-loggers")).toHaveText(
    "Members who share their logs: dana_rd, sam_k.",
  );
  // T47: each name links to that member's public profile.
  const loggers = page.getByTestId("local-loggers").getByRole("link");
  await expect(loggers).toHaveText(["dana_rd", "sam_k"]);
  await expect(loggers.first()).toHaveAttribute("href", "/profile/dana_rd");
  await expect(loggers.nth(1)).toHaveAttribute("href", "/profile/sam_k");
  await expect(page.getByTestId("local-mine")).toHaveText("Your last 7 days: 28 g in all.");

  // The log call's alert replaces the warning, in the same place, and is announced.
  alerts = [details().allergens[0]];
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-done")).toContainText("Logged 28 g");
  await expect(logSection.getByRole("alert")).toHaveText("Contains Milk, which you avoid.");
  await expect(page.getByTestId("avoid-warning")).toHaveCount(0);
  await expect(page.getByTestId("local-week")).toHaveText(
    "Logged 4 times in the last 7 days by 2 members.",
  );
  await expect(page.getByTestId("local-mine")).toHaveText("Your last 7 days: 84 g in all.");

  // When the API matched nothing (the dictionary changed since), the warning goes too.
  alerts = [];
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-done")).toBeVisible();
  await expect(page.getByTestId("log-alert")).toHaveCount(0);
  await expect(page.getByTestId("avoid-warning")).toHaveCount(0);

  // A failed log never sits beside an earlier log's alert: the settings warning comes back instead.
  alerts = [details().allergens[0]];
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-alert")).toBeVisible();
  answer = "lost";
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-error")).toBeVisible();
  await expect(page.getByTestId("log-alert")).toHaveCount(0);
  await expect(page.getByTestId("avoid-warning")).toHaveText("Contains Milk, which you avoid.");

  // A session that ended answers Log with 401: the page stops treating the visitor as a member and
  // moves the sections back, but the log form keeps its meal and shows the log-in prompt.
  await page.getByLabel("Meal").selectOption("dinner");
  answer = "signedOut";
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-signed-out")).toBeVisible();
  await expect
    .poll(() => sectionOrder(page))
    .toEqual(["Allergens detected", "Log this food", "Nutrients", "Ingredients", "On healthEat"]);
  await expect(page.getByTestId("log-signed-out")).toBeVisible();
  await expect(page.getByLabel("Meal")).toHaveValue("dinner");
  await expect(page.getByTestId("local-mine")).toHaveCount(0);
});

// The warning above Log is the page's safety promise: a settings read that fails is said, never
// shown as "nothing avoided", and Check again reads it once more.
test("details for a member: a failed allergen settings read is said, and Check again warns", async ({
  page,
}) => {
  const reg = await page.request.post("/api/auth/register", { data: makeAccount("mfail") });
  expect(reg.status(), await reg.text()).toBe(201);
  let settingsUp = false;
  await page.route("**/api/users/me/allergens", (route) =>
    settingsUp
      ? route.fulfill({
          json: UserAllergensResponse.parse({
            allergens: [{ key: "milk", displayName: "Milk", mode: "avoid", weeklyThreshold: null }],
          }),
        })
      : route.fulfill({ status: 503, json: { error: "database_unavailable" } }),
  );
  await page.route("**/api/foods/2001", (route) => route.fulfill({ json: details() }));
  await page.goto("/details/2001");
  const unknown = page.getByTestId("avoid-unknown");
  await expect(unknown).toContainText("Could not check your allergen settings", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("avoid-warning")).toHaveCount(0);
  settingsUp = true;
  await unknown.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByTestId("avoid-warning")).toHaveText("Contains Milk, which you avoid.");
  await expect(unknown).toHaveCount(0);
});

// Signed in as someone else in another tab: this tab's last log answer and the earlier member's own
// grams are not shown to the new account.
test("details: another account in another tab drops the last log's answer and the earlier grams", async ({
  page,
}) => {
  await mockSession(page, { username: "acct_a", roles: ["member"], activeRole: "member" });
  let viewer = "acct_a";
  await page.route("**/api/foods/2001", (route) =>
    route.fulfill({
      json: details({
        localStats: {
          logCount7d: 3,
          memberCount7d: 2,
          publicLoggers: [],
          myGrams7d: viewer === "acct_a" ? 28 : 0,
        },
      }),
    }),
  );
  await page.route("**/api/users/me/logs", (route) =>
    route.fulfill({
      status: 201,
      json: LogEntryCreated.parse({
        entry: {
          id: "6560f0f0f0f0f0f0f0f0f0f2",
          date: "2026-11-17",
          meal: "lunch",
          fdcId: 2001,
          description: "Mock cheddar",
          grams: 28,
          source: "search",
          confidence: 1,
          createdAt: FETCHED_AT,
        },
        alerts: [details().allergens[0]],
      }),
    }),
  );
  await page.goto("/details/2001");
  await expect(page.getByTestId("local-mine")).toHaveText("Your last 7 days: 28 g in all.", {
    timeout: 30_000,
  });
  await page.getByRole("button", { name: "Log 28 g" }).click();
  await expect(page.getByTestId("log-done")).toBeVisible();
  await expect(page.getByTestId("log-alert")).toBeVisible();

  // Another tab signs in as acct_b; this tab learns it when it gets focus again.
  viewer = "acct_b";
  await mockSession(page, { username: "acct_b", roles: ["member"], activeRole: "member" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("local-mine")).toHaveText(
    "You have not logged it in your last 7 days.",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("log-done")).toHaveCount(0);
  await expect(page.getByTestId("log-alert")).toHaveCount(0);
});

// #51: the API writes one entry per requestId, so a tap repeated after a lost answer must reuse it,
// while a new log (after a success, or of a different amount) must not.
test("log this: a retry after a lost answer reuses its requestId, a new log gets a new one", async ({
  page,
}) => {
  await page.route("**/api/foods/2001", (route) => route.fulfill({ json: details() }));
  const ids: string[] = [];
  await page.route("**/api/users/me/logs", (route) => {
    const body = route.request().postDataJSON() as { requestId?: string; grams: number };
    ids.push(body.requestId ?? "");
    if (ids.length === 1) return route.abort("failed"); // the write may have happened; no answer
    return route.fulfill({
      status: ids.length === 2 ? 200 : 201, // 200: the API replaying the first write
      json: LogEntryCreated.parse({
        entry: {
          id: "6560f0f0f0f0f0f0f0f0f0f0",
          date: "2026-11-17",
          meal: "lunch",
          fdcId: 2001,
          description: "Mock cheddar",
          grams: body.grams,
          source: "search",
          confidence: 1,
          createdAt: FETCHED_AT,
        },
        alerts: [],
      }),
    });
  });
  await page.goto("/details/2001");
  await page.getByLabel("Meal").selectOption("lunch");
  const log = page.getByRole("button", { name: "Log 28 g" });
  await log.click();
  await expect(page.getByTestId("log-error")).toBeVisible();
  await log.click();
  await expect(page.getByTestId("log-done")).toBeVisible();
  await log.click();
  await expect.poll(() => ids.length).toBe(3);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(ids[1]).toBe(ids[0]);
  expect(ids[2]).not.toBe(ids[0]);
});

test("an unknown food and a malformed id", async ({ page }) => {
  await page.route("**/api/foods/999999999", (route) =>
    route.fulfill({ status: 404, json: { error: "food_not_found" } }),
  );
  await page.goto("/details/999999999");
  await expect(page.getByTestId("food-error")).toContainText("Food not found");

  const res = await page.goto("/details/not-a-number");
  expect(res?.status()).toBe(404);
});

// T47: the rubric maps Details to /details/{id}; old /food/{id} links and bookmarks still land there.
test("an old /food/ link redirects permanently to /details/ and keeps the log date", async ({
  page,
}) => {
  const res = await page.request.get("/food/2001?date=2026-11-20", { maxRedirects: 0 });
  expect(res.status()).toBe(308);
  expect(res.headers()["location"]).toBe("/details/2001?date=2026-11-20");
});

test("no horizontal scrolling at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await mockSearch(page);
  await page.route("**/api/foods/2001", (route) => route.fulfill({ json: details() }));
  for (const url of ["/search?q=a+very+long+search+term+for+narrow+screens", "/details/2001"]) {
    await page.goto(url);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.getByText(/result on page 1|Mock cheddar/).first()).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, url).toBeLessThanOrEqual(0);
  }
});
