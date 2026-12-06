import { expect, test } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";
// From source, not "@healtheat/shared": the preview's Playwright job does not build dist/.
import {
  FoodSearchResponse,
  MemberProfileView,
  SummaryResponse,
  UserAllergensResponse,
} from "../packages/shared/src/index";
import type { FoodSummary } from "../packages/shared/src/index";
import { makeAccount } from "./helpers";

// T17: the coaching loop end to end, on the real stack (design doc, Success Criteria, the "whoa" demo:
// a soy hard alert on a dark chocolate bar through "soy lecithin" in its ingredients, and a low 7-day
// band that close the gap fills). The page specs cover each screen against mocks; this one joins them
// with nothing mocked: the real API, the real matcher, the real summary and USDA FoodData Central.
//
// The other [→E2E] flows of the coverage diagram are covered by the page specs: register and log a
// food, and anonymous search to Details to the sign-in prompt (search-details.spec.ts, real USDA);
// account deletion (profile.spec.ts, real stack: the deleted account cannot log in); photo logging
// (photo-log.spec.ts, the vision call mocked, the log route real); the Curator dictionary and Admin
// accounts (curate.spec.ts and admin.spec.ts, sessions mocked, since neither role can be had on a
// preview from a spec: e2e/role-mocks.ts), with the role guards and the re-match in the API tests.
//
// USDA: the local stack shares api.data.gov's DEMO_KEY (a few requests an hour); when it is spent the
// spec skips locally and says so. Against a deployment (CI sets BASE_URL to the preview, which has
// USDA_API_KEY) an unavailable USDA fails it.

/** True only for the API's own "USDA is down" answer (503 usda_unavailable), never another failure. */
async function usdaDown(res: { status(): number; json(): Promise<unknown> }): Promise<boolean> {
  if (res.status() !== 503) return false;
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return body.error === "usda_unavailable";
}

/** Skips on the local stack when USDA is down; a deployment must have it, and any other error fails. */
function skipIfUsdaDown(down: boolean) {
  test.skip(
    down && !process.env.BASE_URL,
    "USDA unavailable on the local stack (DEMO_KEY quota spent); run against a preview",
  );
}

/**
 * A time zone where it is between 03:00 and 20:59 now, so a run (at most 3 minutes) never crosses
 * the member's midnight and every log lands on one "today".
 */
function midDayZone(): string {
  const zones = ["UTC", "Asia/Tokyo", "America/Los_Angeles", "Europe/Berlin", "Asia/Kolkata"];
  const hour = (timeZone: string) =>
    Number(
      new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(
        new Date(),
      ),
    );
  return zones.find((z) => hour(z) >= 3 && hour(z) <= 20) ?? "UTC";
}

/** A Branded dark chocolate whose ingredient list carries soy lecithin, found through the real search. */
async function findSoyChocolate(request: APIRequestContext): Promise<FoodSummary> {
  for (const page of [1, 2, 3]) {
    const res = await request.get(
      `/api/foods/search?q=${encodeURIComponent("dark chocolate soy lecithin")}&dataType=Branded&page=${page}`,
    );
    skipIfUsdaDown(await usdaDown(res));
    expect(res.status(), await res.text()).toBe(200);
    const { foods } = FoodSearchResponse.parse(await res.json());
    const hit = foods.find(
      (f) => /chocolate/i.test(f.description) && /soy\s+lecithin/i.test(f.ingredientsText ?? ""),
    );
    if (hit) return hit;
  }
  throw new Error("no Branded dark chocolate with soy lecithin in three pages of USDA results");
}

async function summary(request: APIRequestContext) {
  const res = await request.get("/api/users/me/summary");
  expect(res.status(), await res.text()).toBe(200);
  return SummaryResponse.parse(await res.json());
}

/** Runs `go` (a navigation or a click) and waits for that food's Details to load. */
async function openDetails(page: Page, fdcId: number, go: () => Promise<unknown>) {
  const answer = page.waitForResponse(
    (r) => new URL(r.url()).pathname === `/api/foods/${fdcId}` && r.request().method() === "GET",
  );
  await go();
  skipIfUsdaDown(await usdaDown(await answer));
  await expect(page.getByTestId("food-title")).toBeVisible({ timeout: 30_000 });
}

/** Logs the open Details page's starting portion; returns once the log is confirmed. */
async function logHere(page: Page) {
  const answer = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/users/me/logs" && r.request().method() === "POST",
  );
  await page.locator("#log").getByRole("button").click();
  skipIfUsdaDown(await usdaDown(await answer));
  await expect(page.getByTestId("log-done")).toBeVisible({ timeout: 30_000 });
}

test("the coaching loop: a soy hard alert from soy lecithin, then close the gap fills the low band", async ({
  page,
}) => {
  test.setTimeout(180_000);

  // A member with body details (so targets and the calorie meter are personal) who avoids soy.
  const reg = await page.request.post("/api/auth/register", {
    data: { ...makeAccount("cl"), timezone: midDayZone() },
  });
  expect(reg.status(), await reg.text()).toBe(201);
  const body = await page.request.put("/api/users/me/profiles/member", {
    data: { sex: "female", birthYear: 1995, heightCm: 165, weightKg: 60, activityLevel: "light" },
  });
  expect(body.status(), await body.text()).toBe(200);
  expect(MemberProfileView.parse(await body.json()).sex).toBe("female");
  const avoid = await page.request.put("/api/users/me/allergens", {
    data: { allergens: [{ key: "soy", mode: "avoid" }] },
  });
  expect(avoid.status(), await avoid.text()).toBe(200);
  expect(UserAllergensResponse.parse(await avoid.json()).allergens).toEqual([
    expect.objectContaining({ key: "soy", mode: "avoid" }),
  ]);

  // Before anything is logged: an empty week.
  await page.goto("/");
  await expect(page.getByTestId("band-header")).toContainText("0 of 7 days logged", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("alert-strip")).toHaveCount(0);

  // Details: the matcher finds soy in the ingredient list, and logging it raises the hard alert.
  const chocolate = await findSoyChocolate(page.request);
  await openDetails(page, chocolate.fdcId, () => page.goto(`/details/${chocolate.fdcId}`));
  await expect(page.getByTestId("allergens")).toContainText("Soy");
  // The form has read the member's allergen settings: the avoided allergen shows above Log. Logging
  // before that read ends records the answer under "still checking", and the page then drops it
  // (a known race, not this test's subject; seen on the PR #99 preview run).
  await expect(page.getByTestId("avoid-warning")).toContainText("Contains Soy", {
    timeout: 30_000,
  });
  await logHere(page);
  await expect(page.getByTestId("log-alert")).toContainText("Contains Soy");

  // Home: today's alert strip names the food, today is logged, and the meter is on.
  await page.goto("/");
  const strip = page.getByTestId("alert-strip");
  await expect(strip).toContainText("Soy detected today in", { timeout: 30_000 });
  // The strip also links to today's log; the food's own link names it.
  await expect(strip.locator(`a[href="/details/${chocolate.fdcId}"]`)).toHaveCount(1);
  await expect(page.getByTestId("band-header")).toContainText("1 of 7 days logged");
  // The meter counts today's log ("so far"), not the "Nothing logged today yet" state.
  await expect(page.getByTestId("calorie-status")).toContainText("so far");
  await expect(page.getByTestId("target-basis")).toContainText("Targets for your sex and age band");

  // Close the gap offers foods for the lowest band, as the summary says.
  const before = await summary(page.request);
  const low = before.bands
    .filter((b) => b.status === "low")
    .sort((a, c) => (a.coverage ?? 0) - (c.coverage ?? 0));
  expect(low.length, "a single chocolate bar leaves some band low").toBeGreaterThan(0);
  const gapBand = low[0];
  const gap = page.getByTestId("close-the-gap");
  await expect(gap.getByRole("heading", { level: 2 })).toHaveText("Close the gap");
  await expect(gap.getByTestId("gap-lead")).toContainText(`${gapBand.name} was low this week`);
  const suggestion = gap.getByTestId("gap-foods").getByRole("link").first();
  await expect(suggestion).toBeVisible({ timeout: 30_000 });
  const href = (await suggestion.getAttribute("href")) ?? "";
  const gapFdcId = Number(/\/details\/(\d+)/.exec(href)?.[1]);
  expect(gapFdcId).toBeGreaterThan(0);
  const gapFood = ((await suggestion.textContent()) ?? "").trim();
  expect(gapFood.length).toBeGreaterThan(0);

  // Logging the suggestion raises that band's daily intake, and logs no soy alert.
  await openDetails(page, gapFdcId, () => suggestion.click());
  await expect(page).toHaveURL(new RegExp(`/details/${gapFdcId}$`));
  await logHere(page);
  await expect(page.getByTestId("log-alert")).toHaveCount(0);
  const after = await summary(page.request);
  const was = before.bands.find((b) => b.key === gapBand.key)!;
  const now = after.bands.find((b) => b.key === gapBand.key)!;
  expect(now.intakePerDay ?? 0).toBeGreaterThan(was.intakePerDay ?? 0);
  expect(now.coverage ?? 0).toBeGreaterThan(was.coverage ?? 0);
  // Still one logged day: both entries are today's (the member's zone is mid-day, see midDayZone).
  expect(after.today).toBe(before.today);
  expect(after.loggedDays).toBe(1);

  // Today's log lists both entries, each linking to its food.
  await page.goto("/log");
  const entries = page.getByTestId("log-entry");
  await expect(entries).toHaveCount(2, { timeout: 30_000 });
  for (const fdcId of [chocolate.fdcId, gapFdcId])
    await expect(entries.locator(`a[href="/details/${fdcId}"]`)).toHaveCount(1);
});

// The preview database is shared: each run deletes the account it made (logs, settings and profiles
// go with it, T5's cascade), so the public feed and the Curator queue are not filled by test runs.
test.afterEach(async ({ page }) => {
  await page.request.delete("/api/users/me").catch(() => undefined);
});
