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

/** Skips on the local stack when USDA answers 503; a deployment must have it. */
function skipIfUsdaDown(status: number) {
  test.skip(
    status === 503 && !process.env.BASE_URL,
    "USDA unavailable on the local stack (DEMO_KEY quota spent); run against a preview",
  );
}

/** A Branded dark chocolate whose ingredient list carries soy lecithin, found through the real search. */
async function findSoyChocolate(request: APIRequestContext): Promise<FoodSummary> {
  for (const page of [1, 2]) {
    const res = await request.get(
      `/api/foods/search?q=${encodeURIComponent("dark chocolate soy lecithin")}&dataType=Branded&page=${page}`,
    );
    skipIfUsdaDown(res.status());
    expect(res.status(), await res.text()).toBe(200);
    const { foods } = FoodSearchResponse.parse(await res.json());
    const hit = foods.find((f) => /soy\s+lecithin/i.test(f.ingredientsText ?? ""));
    if (hit) return hit;
  }
  throw new Error("no Branded dark chocolate with soy lecithin in two pages of USDA results");
}

async function summary(request: APIRequestContext) {
  const res = await request.get("/api/users/me/summary");
  expect(res.status(), await res.text()).toBe(200);
  return SummaryResponse.parse(await res.json());
}

/** Opens a food's Details and logs its starting portion; returns once the log is confirmed. */
async function logFromDetails(page: Page, fdcId: number) {
  await page.goto(`/food/${fdcId}`);
  await expect(page.getByTestId("food-title").or(page.getByTestId("food-error"))).toBeVisible({
    timeout: 30_000,
  });
  const failed = page.getByTestId("food-error");
  if (await failed.isVisible()) skipIfUsdaDown(503);
  await expect(page.getByTestId("food-title")).toBeVisible();
  await page.locator("#log").getByRole("button").click();
  await expect(page.getByTestId("log-done").or(page.getByTestId("log-error"))).toBeVisible({
    timeout: 30_000,
  });
  const error = page.getByTestId("log-error");
  if (await error.isVisible()) {
    skipIfUsdaDown((await error.textContent())?.includes("USDA") ? 503 : 0);
  }
  await expect(page.getByTestId("log-done")).toBeVisible();
}

test("the coaching loop: a soy hard alert from soy lecithin, then close the gap fills the low band", async ({
  page,
}) => {
  test.setTimeout(180_000);

  // A member with body details (so targets and the calorie meter are personal) who avoids soy.
  const reg = await page.request.post("/api/auth/register", { data: makeAccount("cl") });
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
  await page.goto(`/food/${chocolate.fdcId}`);
  await expect(page.getByTestId("food-title")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("allergens")).toContainText("Soy");
  await logFromDetails(page, chocolate.fdcId);
  await expect(page.getByTestId("log-alert")).toContainText("Contains Soy");

  // Home: today's alert strip names the food, today is logged, and the meter is on.
  await page.goto("/");
  const strip = page.getByTestId("alert-strip");
  await expect(strip).toContainText("Soy detected today in", { timeout: 30_000 });
  await expect(strip.getByRole("link")).toHaveAttribute("href", `/food/${chocolate.fdcId}`);
  await expect(page.getByTestId("band-header")).toContainText("1 of 7 days logged");
  await expect(page.getByTestId("calorie-status")).toBeVisible();
  await expect(page.getByTestId("target-basis")).not.toContainText("adult reference");

  // Close the gap offers foods for the lowest band, as the summary says.
  const before = await summary(page.request);
  const low = before.bands
    .filter((b) => b.status === "low")
    .sort((a, c) => (a.coverage ?? 0) - (c.coverage ?? 0));
  expect(low.length, "a single chocolate bar leaves some band low").toBeGreaterThan(0);
  const gapBand = low[0];
  const gap = page.getByTestId("close-the-gap");
  await expect(gap.getByRole("heading", { level: 2 })).toContainText(
    `Close the gap: ${gapBand.name}`,
  );
  const suggestion = gap.getByTestId("gap-foods").getByRole("link").first();
  await expect(suggestion).toBeVisible({ timeout: 30_000 });
  const href = (await suggestion.getAttribute("href")) ?? "";
  const gapFdcId = Number(href.replace("/food/", ""));
  expect(gapFdcId).toBeGreaterThan(0);

  // Logging the suggestion raises that band's daily intake, and logs no soy alert.
  await suggestion.click();
  await expect(page).toHaveURL(new RegExp(`/food/${gapFdcId}$`));
  await logFromDetails(page, gapFdcId);
  await expect(page.getByTestId("log-alert")).toHaveCount(0);
  const after = await summary(page.request);
  const was = before.bands.find((b) => b.key === gapBand.key)!;
  const now = after.bands.find((b) => b.key === gapBand.key)!;
  expect(now.intakePerDay ?? 0).toBeGreaterThan(was.intakePerDay ?? 0);
  expect(now.coverage ?? 0).toBeGreaterThan(was.coverage ?? 0);
  // Still one logged day: both entries are today's.
  expect(after.loggedDays).toBe(1);

  // Today's log lists both entries.
  await page.goto("/log");
  await expect(page.getByText(chocolate.description, { exact: false }).first()).toBeVisible({
    timeout: 30_000,
  });
});
