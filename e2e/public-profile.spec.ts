import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { PublicProfileView } from "../packages/shared/src/index";
import { makeAccount } from "./helpers";
import { MEMBER_PROFILE } from "./role-mocks";

// T47: /profile/{username}, the public profile (design doc, Pages table: "Public profile (sensitive
// hidden)"). Anyone can open it, anonymous visitors included; private fields never show, even to the owner.

/** The value beside a label in the public facts list. */
function fact(page: Page, label: string): Locator {
  return page
    .getByTestId("public-facts")
    .locator(`xpath=.//dt[normalize-space()="${label}"]/following-sibling::dd[1]`);
}

test("an anonymous visitor sees a member's public profile, never the email, and the phone only when shared", async ({
  page,
  request,
}) => {
  // `request` keeps its own cookies, so the account signs up there and the page stays anonymous.
  const account = makeAccount("pub");
  const reg = await request.post("/api/auth/register", { data: account });
  expect(reg.status(), await reg.text()).toBe(201);
  const phone = await request.put("/api/users/me/profiles/member", {
    data: { phone: "555-0100", showPhoneOnProfile: false },
  });
  expect(phone.status(), await phone.text()).toBe(200);

  await page.goto(`/profile/${account.username}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(account.username, {
    timeout: 30_000,
  });
  await expect(fact(page, "Roles")).toHaveText("Member");
  await expect(fact(page, "Member since")).not.toBeEmpty();
  await expect(page.getByRole("main")).not.toContainText(account.email);
  await expect(page.getByRole("main")).not.toContainText("555-0100");
  await expect(page.getByTestId("public-self")).toHaveCount(0);

  const shown = await request.put("/api/users/me/profiles/member", {
    data: { showPhoneOnProfile: true },
  });
  expect(shown.status(), await shown.text()).toBe(200);
  await page.reload();
  await expect(page.getByTestId("public-facts")).toContainText("555-0100", { timeout: 30_000 });
});

test("a Curator's public profile shows credentials, bio and specialties", async ({ page }) => {
  await page.route("**/api/users/mock_curator", (route) =>
    route.fulfill({
      json: PublicProfileView.parse({
        username: "mock_curator",
        roles: ["member", "curator"],
        memberSince: "2026-11-01T12:00:00.000Z",
        curator: {
          credentials: "RD, CDN",
          bio: "Allergy dietitian.",
          specialties: ["dairy", "FODMAP"],
        },
        phone: null,
        self: false,
        private: null,
      }),
    }),
  );
  await page.goto("/profile/mock_curator");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("mock_curator");
  await expect(fact(page, "Roles")).toHaveText("Member, Curator");
  await expect(fact(page, "Member since")).toHaveText("Nov 1, 2026");
  const curator = page.getByTestId("public-curator");
  await expect(curator).toContainText("RD, CDN");
  await expect(curator).toContainText("Allergy dietitian.");
  await expect(curator).toContainText("dairy");
  await expect(curator).toContainText("FODMAP");
});

test("an Admin's own public view leaves out Admin and the private fields; a Curator with no details says so", async ({
  page,
}) => {
  // The API sends `admin` in roles, and the private fields, to the account itself only; this page is
  // the one thing that keeps both off "your public profile, as anyone sees it".
  await page.route("**/api/users/boss_admin", (route) =>
    route.fulfill({
      json: PublicProfileView.parse({
        username: "boss_admin",
        roles: ["member", "curator", "admin"],
        memberSince: "2026-11-01T12:00:00.000Z",
        curator: { credentials: null, bio: null, specialties: [] },
        phone: null,
        self: true,
        private: { email: "boss_admin@example.com", member: MEMBER_PROFILE },
      }),
    }),
  );
  await page.goto("/profile/boss_admin");
  await expect(page.getByTestId("public-self")).toContainText("This is your public profile");
  await expect(fact(page, "Roles")).toHaveText("Member, Curator");
  await expect(page.getByRole("main")).not.toContainText("Admin");
  await expect(page.getByRole("main")).not.toContainText("boss_admin@example.com");
  await expect(page.getByTestId("public-curator")).toContainText("No curator details yet.");
});

test("a failed load says why and Try again loads the profile; it is not called a missing account", async ({
  page,
}) => {
  // Every load fails until the test says otherwise (a dev-mode double render may load twice).
  let fail = true;
  await page.route("**/api/users/outage_member", (route) => {
    if (fail) return route.fulfill({ status: 503, json: { error: "database_unavailable" } });
    return route.fulfill({
      json: PublicProfileView.parse({
        username: "outage_member",
        roles: ["member"],
        memberSince: "2026-11-01T12:00:00.000Z",
        curator: null,
        phone: null,
        self: false,
        private: null,
      }),
    });
  });
  await page.goto("/profile/outage_member");
  const error = page.getByTestId("public-error");
  await expect(error).toContainText("The database is not answering right now");
  await expect(page.getByTestId("public-missing")).toHaveCount(0);
  fail = false;
  await error.getByRole("button", { name: "Try again" }).click();
  await expect(fact(page, "Roles")).toHaveText("Member");
  await expect(page.getByTestId("public-error")).toHaveCount(0);
});

test("an unknown name says so with a way home, and a malformed name is a 404", async ({ page }) => {
  await page.goto(`/profile/${makeAccount("none").username}`);
  const missing = page.getByTestId("public-missing");
  await expect(missing).toContainText("There is no account named", { timeout: 30_000 });
  await expect(missing.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");

  const res = await page.goto("/profile/Not%20A%20Name!");
  expect(res?.status()).toBe(404);
});

test("another spelling of a username goes to that profile's one address", async ({ page }) => {
  await page.route("**/api/users/mock_curator", (route) =>
    route.fulfill({
      json: PublicProfileView.parse({
        username: "mock_curator",
        roles: ["member"],
        memberSince: "2026-11-01T12:00:00.000Z",
        curator: null,
        phone: null,
        self: false,
        private: null,
      }),
    }),
  );
  await page.goto("/profile/Mock_Curator");
  await expect(page).toHaveURL(/\/profile\/mock_curator$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("mock_curator");
});

test("the owner sees their public profile as others do, with a way back to edit it", async ({
  page,
}) => {
  const account = makeAccount("self");
  const reg = await page.request.post("/api/auth/register", { data: account });
  expect(reg.status(), await reg.text()).toBe(201);

  // The own profile links to the public view, and says what it shows.
  await page.goto("/profile");
  await expect(page.getByText("your phone only if you choose to show it")).toBeVisible({
    timeout: 30_000,
  });
  const link = page.getByRole("link", { name: "See your public profile" });
  await expect(link).toHaveAttribute("href", `/profile/${account.username}`, { timeout: 30_000 });
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/profile/${account.username}$`));

  const self = page.getByTestId("public-self");
  await expect(self).toContainText("This is your public profile", { timeout: 30_000 });
  await expect(self.getByRole("link", { name: "your profile" })).toHaveAttribute(
    "href",
    "/profile",
  );
  // The API sends the owner their private fields; the public page still leaves them out.
  await expect(page.getByRole("main")).not.toContainText(account.email);
});

test("no horizontal scrolling at phone width", async ({ page, request }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  // The longest username there is (24 characters), the case the heading's wrap rule is for.
  const account = makeAccount("narrowname");
  expect(account.username).toHaveLength(24);
  expect((await request.post("/api/auth/register", { data: account })).status()).toBe(201);
  await page.goto(`/profile/${account.username}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(account.username, {
    timeout: 30_000,
  });
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});
