import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { LogListResponse } from "../packages/shared/src/index";
import { expectPlaceholders, makeAccount } from "./helpers";

// Lane B (T12): /profile, the own-profile page (design doc, Pages table; R3-11, R3-14). Sharing
// choices and the phone number are saved through PUT /api/users/me/profiles/member, and Delete
// account runs DELETE /api/users/me. Done when: the deleted account can no longer log in.

/**
 * Waits until every /profile section has finished loading. A test that then ends the session from
 * "another tab" must wait: a section still loading would get a 401 for the ended session, and the page
 * would rightly sign itself out (T47 added a section that loads two requests in turn).
 */
async function profileLoaded(page: Page) {
  await expect(page.getByTestId("body-form")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("allergen-settings-form")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("recent-logs")).toBeVisible({ timeout: 30_000 });
}

/** A schema-shaped log entry for mocked GET /api/users/me/logs answers. */
function logEntry(
  id: string,
  date: string,
  meal: string,
  fdcId: number,
  description: string | null,
  grams: number,
) {
  return {
    id,
    date,
    meal,
    fdcId,
    description,
    grams,
    source: "search",
    confidence: 1,
    createdAt: `${date}T12:00:00.000Z`,
  };
}

async function signUp(page: Page, prefix: string) {
  const account = makeAccount(prefix);
  const res = await page.request.post("/api/auth/register", { data: account });
  expect(res.status(), await res.text()).toBe(201);
  return account;
}

test("a signed-out visitor is sent to log in", async ({ page }) => {
  await page.goto("/profile");
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
});

test("the nav opens the profile, and sharing choices and the phone are saved", async ({ page }) => {
  const account = await signUp(page, "pf");
  await page.goto("/");
  await page.getByTestId("nav-username").click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your profile");
  await expect(page.getByTestId("profile-username")).toHaveText(account.username);
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue(account.email);

  const publicLogs = page.getByRole("checkbox", { name: /Public logs/ });
  const showPhone = page.getByRole("checkbox", { name: /Show my phone number/ });
  await expect(publicLogs).not.toBeChecked();
  await expect(showPhone).not.toBeChecked();

  // A phone to show is required, and its format is checked before the API is called.
  await showPhone.check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#field-phone-error")).toContainText("Add a phone number");
  await page.getByLabel("Phone number (optional)").fill("call me");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("#field-phone-error")).toContainText("digits");

  await page.getByLabel("Phone number (optional)").fill("+1 (617) 555-0100");
  await publicLogs.check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible({
    timeout: 30_000,
  });

  // The public profile now carries the phone; a reload shows the saved choices.
  const pub = await page.request.get(`/api/users/${account.username}`);
  expect(pub.status()).toBe(200);
  expect(((await pub.json()) as { phone: string | null }).phone).toBe("+1 (617) 555-0100");
  await page.reload();
  await expect(page.getByRole("checkbox", { name: /Public logs/ })).toBeChecked({
    timeout: 30_000,
  });
  await expect(page.getByLabel("Phone number (optional)")).toHaveValue("+1 (617) 555-0100");

  // Hiding it again takes the phone off the public profile.
  await page.getByRole("checkbox", { name: /Show my phone number/ }).uncheck();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible({
    timeout: 30_000,
  });
  const hidden = await page.request.get(`/api/users/${account.username}`);
  expect(((await hidden.json()) as { phone: string | null }).phone).toBeNull();
});

// v2 UI design (T37): the Account section is a form of its own, and no Save on the page is filled.
test("the email is edited from the Account form, and every Save is a bordered button", async ({
  page,
  request,
}) => {
  const account = await signUp(page, "pe");
  await page.goto("/profile");
  const form = page.getByTestId("email-form");
  const email = form.getByLabel("Email", { exact: true });
  await expect(email).toHaveValue(account.email, { timeout: 30_000 });

  // Checked before the API is called.
  let puts = 0;
  page.on("request", (r) => {
    if (r.method() === "PUT" && new URL(r.url()).pathname === "/api/users/me") puts += 1;
  });
  await email.fill("not an email");
  await form.getByRole("button", { name: "Save email" }).click();
  await expect(page.locator("#field-email-error")).toContainText("Enter an email address");
  expect(puts).toBe(0);

  // Saved, lowercased by the API, and the session now carries it.
  const next = `New_${account.email}`;
  await email.fill(next);
  await form.getByRole("button", { name: "Save email" }).click();
  await expect(form.getByRole("status")).toHaveText("Saved.", { timeout: 30_000 });
  await expect(email).toHaveValue(next.toLowerCase());
  const me = await page.request.get("/api/auth/me");
  expect(((await me.json()) as { user: { email: string } }).user.email).toBe(next.toLowerCase());
  await page.reload();
  await expect(page.getByTestId("email-form").getByLabel("Email", { exact: true })).toHaveValue(
    next.toLowerCase(),
    { timeout: 30_000 },
  );

  // Another account's email is refused on the field, by the real API. `request` keeps its own cookies,
  // so registering there leaves this page signed in as the first account.
  const other = makeAccount("po");
  const reg = await request.post("/api/auth/register", { data: other });
  expect(reg.status(), await reg.text()).toBe(201);
  await email.fill(other.email);
  await form.getByRole("button", { name: "Save email" }).click();
  await expect(page.locator("#field-email-error")).toHaveText(
    "Another account already uses that email.",
    { timeout: 30_000 },
  );
  // Focus is not on the field, so the error is announced as it appears.
  await expect(page.locator("#field-email-error")).toHaveAttribute("role", "alert");

  // Four independent forms, none of them with a filled Save.
  await expect(page.getByTestId("body-form")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("allergen-settings-form")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /^Save/ })).toHaveCount(4);
  await expect(page.locator("main button.primary")).toHaveCount(0);
});

// Another tab signed in as someone else between the session check and the write: the PUT's answer
// names that account, so the form says so instead of "Saved." (and the page catches up).
test("Save email says so when the answer is for another account", async ({ page }) => {
  const account = await signUp(page, "pw");
  await page.goto("/profile");
  const form = page.getByTestId("email-form");
  const email = form.getByLabel("Email", { exact: true });
  await expect(email).toHaveValue(account.email, { timeout: 30_000 });
  await page.route("**/api/users/me", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const real = await route.fetch();
    const body = (await real.json()) as { user: { username: string } };
    body.user.username = "someone_else";
    return route.fulfill({ response: real, json: body });
  });
  await email.fill(`w_${account.email}`);
  await form.getByRole("button", { name: "Save email" }).click();
  await expect(form.getByRole("alert")).toContainText(
    "You are no longer signed in as this account here",
    { timeout: 30_000 },
  );
  await expect(form.getByRole("status")).toHaveCount(0);
});

test("Delete never removes an account another tab signed in to meanwhile", async ({ page }) => {
  const first = await signUp(page, "pa");
  await page.goto("/profile");
  await expect(page.getByTestId("profile-username")).toHaveText(first.username, {
    timeout: 30_000,
  });
  await profileLoaded(page);
  await page.getByRole("button", { name: "Delete account…" }).click();
  await page.getByLabel(/Type your username/).fill(first.username);

  // Another tab logs out and registers a second account: the cookie now names that one, while this
  // page still shows the first and the form is armed. page.request shares the browser's cookies.
  expect((await page.request.post("/api/auth/logout")).ok()).toBe(true);
  const second = await signUp(page, "pb");

  await page.getByRole("button", { name: "Delete my account permanently" }).click();

  // The page checks the session first and shows the account the cookie names; nothing is deleted.
  await expect(page.getByTestId("profile-username")).toHaveText(second.username, {
    timeout: 30_000,
  });
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your profile");
  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);
  expect(((await me.json()) as { user: { username: string } }).user.username).toBe(second.username);
  expect((await page.request.get(`/api/users/${first.username}`)).status()).toBe(200);
});

test("a refused delete shows why and keeps the account", async ({ page }) => {
  const account = await signUp(page, "pr");
  await page.route("**/api/users/me", (route) =>
    route.request().method() === "DELETE"
      ? route.fulfill({ status: 409, json: { error: "last_admin" } })
      : route.continue(),
  );
  await page.goto("/profile");
  await page.getByRole("button", { name: "Delete account…" }).click({ timeout: 30_000 });
  await page.getByLabel(/Type your username/).fill(account.username);
  const confirm = page.getByRole("button", { name: "Delete my account permanently" });
  await confirm.click();
  await expect(page.locator(".form-error")).toContainText("only Admin", { timeout: 30_000 });
  await expect(confirm).toBeEnabled();
  await expect(page.getByTestId("nav-username")).toHaveText(account.username);
});

test("Delete account asks for the username, deletes, and the account cannot log in", async ({
  page,
}) => {
  const account = await signUp(page, "pd");
  await page.goto("/profile");
  await expect(page.getByTestId("profile-username")).toHaveText(account.username, {
    timeout: 30_000,
  });

  // Cancel leaves everything as it was.
  await page.getByRole("button", { name: "Delete account…" }).click();
  const confirm = page.getByRole("button", { name: "Delete my account permanently" });
  await expect(confirm).toBeEnabled();
  // T48: every field on the member's profile, the delete confirmation included, has a placeholder.
  await profileLoaded(page);
  await expectPlaceholders(page);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);

  // A name that does not match deletes nothing and says what to type (v2 UI design, T37).
  let deletes = 0;
  page.on("request", (r) => {
    if (r.method() === "DELETE" && new URL(r.url()).pathname === "/api/users/me") deletes += 1;
  });
  await page.getByRole("button", { name: "Delete account…" }).click();
  const typed = page.getByLabel(/Type your username/);
  await typed.fill("someone_else");
  await confirm.click();
  await expect(page.locator("#field-confirm-username-error")).toHaveText(
    `Type ${account.username} exactly to delete the account.`,
  );
  // Focus moves to the field, which reads the message out (so it is not also an alert).
  await expect(typed).toBeFocused();
  await expect(typed).toHaveAttribute("aria-invalid", "true");
  await expect(typed).toHaveAccessibleDescription(
    `Type ${account.username} exactly to delete the account.`,
  );
  // "Exactly" means it: the name in capitals is refused too.
  await typed.fill(account.username.toUpperCase());
  await confirm.click();
  await expect(page.locator("#field-confirm-username-error")).toBeVisible();
  expect(deletes).toBe(0);
  // A phone keyboard's trailing space after a suggestion is not a mismatch.
  await typed.fill(`${account.username} `);
  await expect(page.locator("#field-confirm-username-error")).toHaveCount(0);
  await confirm.click();

  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Account deleted", {
    timeout: 30_000,
  });
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  await expect(page.getByTestId("nav-username")).toHaveCount(0);

  // The account is gone: its public profile is 404 and the old password no longer logs in.
  expect((await page.request.get(`/api/users/${account.username}`)).status()).toBe(404);
  await page.goto("/login");
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator(".form-error")).toHaveText("Wrong username or password.", {
    timeout: 30_000,
  });
  await expect(page.getByTestId("nav-username")).toHaveCount(0);
});

test("the profile fits a phone screen", async ({ page }) => {
  await signUp(page, "pw");
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/profile");
  await expect(page.getByTestId("profile-username")).toBeVisible({ timeout: 30_000 });
  // Measured once the settings forms (the widest sections) have loaded, not their "Loading…".
  await expect(page.getByTestId("body-form")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("allergen-settings-form")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Delete account…" }).click();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

// T47: the rubric asks the profile to list the user's own data with links. The logs are mocked
// (schema-checked) because logging a real food needs USDA, which the local DEMO_KEY often refuses.
test("the profile lists recent logs and the most-logged foods, each linking to the food and the day", async ({
  page,
}) => {
  await signUp(page, "activity");
  const asked: URL[] = [];
  await page.route("**/api/users/me/logs*", (route) => {
    asked.push(new URL(route.request().url()));
    return route.fulfill({
      json: LogListResponse.parse({
        from: "2026-11-01",
        to: "2026-11-30",
        // The API answers oldest first.
        entries: [
          logEntry("a1", "2026-11-20", "breakfast", 2001, "Oats", 40),
          logEntry("a2", "2026-11-21", "lunch", 2002, "Greek yogurt", 150),
          logEntry("a3", "2026-11-22", "breakfast", 2001, "Oats", 45.5),
        ],
      }),
    });
  });
  await page.goto("/profile");
  const recent = page.getByTestId("recent-logs");
  await expect(recent.getByRole("listitem")).toHaveCount(3, { timeout: 30_000 });
  // Newest first, each with links to the food and to its day log.
  const first = recent.getByRole("listitem").first();
  await expect(first.getByRole("link", { name: "Oats" })).toHaveAttribute("href", "/details/2001");
  await expect(first.getByRole("link", { name: "Nov 22" })).toHaveAttribute(
    "href",
    "/log/2026-11-22",
  );
  await expect(first).toContainText("Breakfast");
  await expect(first).toContainText("45.5 g");

  const top = page.getByTestId("top-foods");
  await expect(top.getByRole("listitem")).toHaveCount(2);
  const most = top.getByRole("listitem").first();
  await expect(most.getByRole("link", { name: "Oats" })).toHaveAttribute("href", "/details/2001");
  await expect(most).toContainText("2 times");
  await expect(top.getByRole("listitem").nth(1)).toContainText("1 time");

  // "The last 30 days": the window asked for ends today and starts 29 days before it.
  const window = asked.at(-1)!;
  const from = Date.parse(`${window.searchParams.get("from")}T00:00:00Z`);
  const to = Date.parse(`${window.searchParams.get("to")}T00:00:00Z`);
  expect((to - from) / 86_400_000).toBe(29);
});

test("the profile shows the 10 newest logs and the top 5 foods, equal counts by name", async ({
  page,
}) => {
  await signUp(page, "heavy");
  // Oldest first, as the API answers. Carrot is logged before Banana and both twice, so first-logged
  // order and name order differ; the newest entry is a photo log whose food has no cached name.
  const foods: Array<[number, string | null]> = [
    [3003, "Carrot"],
    [3001, "Apple"],
    [3003, "Carrot"],
    [3002, "Banana"],
    [3002, "Banana"],
    [3005, "Eggs"],
    [3005, "Eggs"],
    [3005, "Eggs"],
    [3005, "Eggs"],
    [3005, "Eggs"],
    [3004, "Dates"],
    [3006, null],
  ];
  await page.route("**/api/users/me/logs*", (route) =>
    route.fulfill({
      json: LogListResponse.parse({
        from: "2026-11-01",
        to: "2026-11-30",
        entries: foods.map(([fdcId, name], i) => {
          const day = `2026-11-${String(i + 1).padStart(2, "0")}`;
          return logEntry(`h${i}`, day, "lunch", fdcId, name, 100);
        }),
      }),
    }),
  );
  await page.goto("/profile");
  const recent = page.getByTestId("recent-logs").getByRole("listitem");
  await expect(recent).toHaveCount(10, { timeout: 30_000 });
  await expect(recent.first().getByRole("link", { name: "Food 3006" })).toHaveAttribute(
    "href",
    "/details/3006",
  );
  // The tenth newest is Nov 3; the two oldest (Nov 1 and Nov 2) are left out.
  await expect(recent.last().getByRole("link", { name: "Nov 3" })).toHaveAttribute(
    "href",
    "/log/2026-11-03",
  );

  const top = page.getByTestId("top-foods").getByRole("link");
  await expect(top).toHaveText(["Eggs", "Banana", "Carrot", "Apple", "Dates"]);
});

test("when the logs cannot load, the activity section says so, the rest of the profile works, and Try again recovers", async ({
  page,
}) => {
  await signUp(page, "actfail");
  // Every load fails until the test says otherwise (a dev-mode double render may load twice).
  let fail = true;
  await page.route("**/api/users/me/logs*", (route) =>
    fail
      ? route.fulfill({ status: 503, json: { error: "database_unavailable" } })
      : route.fallback(),
  );
  await page.goto("/profile");
  const error = page.getByTestId("activity-error");
  await expect(error).toContainText("Your logs could not be loaded.", { timeout: 30_000 });
  await expect(error).toContainText("The database is not answering right now");
  await expect(page.getByTestId("body-form")).toBeVisible();
  fail = false;
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("recent-logs")).toContainText(
    "No meals logged in the last 30 days",
    { timeout: 30_000 },
  );
  await expect(page.getByTestId("activity-error")).toHaveCount(0);
});

test("a profile with no logs says so and points to search and the day log", async ({ page }) => {
  await signUp(page, "nologs");
  await page.goto("/profile");
  const recent = page.getByTestId("recent-logs");
  await expect(recent).toContainText("No meals logged in the last 30 days", { timeout: 30_000 });
  await expect(recent.getByRole("link", { name: "Search foods" })).toHaveAttribute(
    "href",
    "/search",
  );
  await expect(recent.getByRole("link", { name: "today’s day log" })).toHaveAttribute(
    "href",
    "/log",
  );
  await expect(page.getByTestId("top-foods")).toHaveCount(0);
});
