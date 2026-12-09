import { expect, test } from "@playwright/test";
import { expectPlaceholders, holdsFor, makeAccount } from "./helpers";

// Lane B: the /register and /login pages and the signed-in nav, driven through a real browser so
// the forms, the client-side validation (RegisterInput/LoginInput from @healtheat/shared) and the
// he_sid cookie set by Express through the /api/* rewrite are exercised together. Each run
// registers fresh throwaway accounts (e2e/helpers.ts).
const account = makeAccount("ui");

test("register, see the nav, log out and log back in through the pages", async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  await page.goto("/register");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Register");

  // Client-side validation stops a bad form before it reaches the API.
  await page.getByLabel("Username").fill("No Spaces!");
  await page.getByLabel("Email").fill("not-an-email");
  await page.getByLabel("Password").fill("short");
  await page.getByRole("button", { name: "Register" }).click();
  await expect(page.locator("#field-username-error")).toContainText("lowercase letters");
  await expect(page.locator("#field-email-error")).toHaveText("Enter a valid email address.");
  await expect(page.locator("#field-password-error")).toContainText("at least 10 characters");
  await expect(page.getByTestId("nav-username")).toHaveCount(0);

  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Email").fill(account.email);
  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Register" }).click();

  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await expect(page.getByTestId("nav-username")).toHaveText(account.username);
  await expect(page.getByTestId("nav-role")).toHaveText("Member");
  const sid = (await context.cookies()).find((c) => c.name === "he_sid");
  expect(sid?.httpOnly, "session cookie is HttpOnly").toBe(true);

  // The session survives a reload: the nav is driven by GET /api/auth/me.
  await page.reload();
  await expect(page.getByTestId("nav-username")).toHaveText(account.username, { timeout: 30_000 });

  // Registering the same username again is a conflict mapped onto the field.
  // (Checked from a page in a fresh, signed-out context so this tab keeps its session.)
  const otherContext = await browser.newContext({ baseURL });
  try {
    const other = await otherContext.newPage();
    await other.goto("/register");
    await other.getByLabel("Username").fill(account.username);
    await other.getByLabel("Email").fill(`dup_${account.email}`);
    await other.getByLabel("Password").fill(account.password);
    await other.getByRole("button", { name: "Register" }).click();
    await expect(other.locator("#field-username-error")).toHaveText("That username is taken.", {
      timeout: 30_000,
    });
  } finally {
    await otherContext.close();
  }

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log in" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("nav-username")).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Log in" })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Username").fill(account.username);
  await page.getByLabel("Password").fill("wrong password");
  await page.getByRole("button", { name: "Log in" }).click();
  // .form-error, not getByRole("alert"): Next.js renders its own route announcer with that role.
  await expect(page.locator(".form-error")).toHaveText("Wrong username or password.", {
    timeout: 30_000,
  });

  await page.getByLabel("Password").fill(account.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  await expect(page.getByTestId("nav-username")).toHaveText(account.username);
  await expect(page.getByTestId("nav-role")).toHaveText("Member");
});

test("a /me answer sent before login cannot sign the user out again", async ({ page, request }) => {
  // Register through a separate cookie jar, so the browser tab itself starts signed out.
  const acct = makeAccount("race");
  const reg = await request.post("/api/auth/register", { data: acct });
  expect(reg.status(), await reg.text()).toBe(201);

  // Hold every /me answer the page asks for before the login (a slow cold function): each is
  // fetched now, without a session, so it is a 401, and delivered only after the login succeeded.
  // `settled` resolves once the browser has the whole held answer (or dropped the request because the
  // page aborted it), so the test waits on the real event instead of a fixed sleep.
  let holding = true;
  const held: { deliver: Promise<void>; settled: Promise<unknown> }[] = [];
  let releaseAll!: () => void;
  const gate = new Promise<void>((r) => (releaseAll = r));
  await page.route("**/api/auth/me", async (route) => {
    if (!holding) return route.continue();
    const request = route.request();
    const settled = Promise.race([
      page.waitForEvent("requestfinished", { predicate: (r) => r === request, timeout: 0 }),
      page.waitForEvent("requestfailed", { predicate: (r) => r === request, timeout: 0 }),
    ]);
    const deliver = (async () => {
      const res = await route.fetch();
      await gate;
      await route.fulfill({ response: res }).catch(() => undefined); // the page may have aborted it
    })();
    held.push({ deliver, settled });
    await deliver;
  });

  await page.goto("/login");
  await expect(page.getByRole("button", { name: "Log in" })).toBeVisible();
  await expect.poll(() => held.length, { timeout: 30_000 }).toBeGreaterThan(0);
  holding = false;
  await page.getByLabel("Username").fill(acct.username);
  await page.getByLabel("Password").fill(acct.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });

  releaseAll();
  await Promise.all(held.map((h) => h.deliver));
  await Promise.all(held.map((h) => h.settled));
  // The stale answers are in the page. Let their promise callbacks run and React commit: a task
  // queued now runs after the microtasks those answers scheduled, and a frame after that commit.
  await page.evaluate(
    () => new Promise((r) => setTimeout(() => requestAnimationFrame(() => setTimeout(r, 0)), 0)),
  );
  const nav = page.getByTestId("nav-username");
  await holdsFor(() => expect(nav).toHaveText(acct.username, { timeout: 100 }));
  await expect(page).toHaveURL(/\/$/);
});

test("a failed logout keeps showing the live session and says so", async ({ page }) => {
  const acct = makeAccount("out");
  // page.request shares the tab's cookies: this signs the tab in.
  const reg = await page.request.post("/api/auth/register", { data: acct });
  expect(reg.status(), await reg.text()).toBe(201);
  await page.goto("/");
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });

  await page.route("**/api/auth/logout", (route) =>
    route.fulfill({ status: 503, json: { error: "database_unavailable" } }),
  );
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByTestId("nav-error")).toContainText("Could not log out");
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username);

  await page.unroute("**/api/auth/logout");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log in" }),
  ).toBeVisible({ timeout: 30_000 });
});

test("a /me error is not shown as signed out, and Retry asks again", async ({ page }) => {
  const acct = makeAccount("me503");
  const reg = await page.request.post("/api/auth/register", { data: acct });
  expect(reg.status(), await reg.text()).toBe(201);

  // A slow Atlas or a cold start: the session is live, the API just cannot say so right now.
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({ status: 503, json: { error: "database_unavailable" } }),
  );
  await page.goto("/");
  await expect(page.getByTestId("nav-error")).toHaveText("Could not check your session.", {
    timeout: 30_000,
  });
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log in" }),
  ).toHaveCount(0);

  await page.unroute("**/api/auth/me");
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });
});

test("a logout in another tab shows as signed out when this tab is used again", async ({
  page,
  context,
}) => {
  const acct = makeAccount("tabs");
  const reg = await page.request.post("/api/auth/register", { data: acct });
  expect(reg.status(), await reg.text()).toBe(201);
  await page.goto("/");
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });

  const tabB = await context.newPage();
  try {
    await tabB.goto("/");
    await tabB.getByRole("button", { name: "Log out" }).click();
    await expect(
      tabB.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log in" }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await tabB.close();
  }

  // Coming back to tab A (headless Chromium does not move focus between pages by itself).
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Log in" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("nav-username")).toHaveCount(0);
  // And the login form is reachable without a reload.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Log in" })
    .click();
  await expect(page).toHaveURL(/\/login$/);
  await holdsFor(() => expect(page).toHaveURL(/\/login$/, { timeout: 100 }), 1_000);
});

// Value: protects=a signed-in visitor who opens /login or /register is sent Home, as the form intends;
//   fails_when=the form's own session check is answered undefined because the app's first check
//   overtook it (so it was before T13), and a signed-in member is shown the form; why_new=no test opens
//   these pages while signed in; seam=none; no_claim=a session that expires while the page loads
for (const path of ["/login", "/register"]) {
  test(`a signed-in visitor who opens ${path} is sent Home`, async ({ page }) => {
    const res = await page.request.post("/api/auth/register", { data: makeAccount("si") });
    expect(res.status(), await res.text()).toBe(201);
    await page.goto(path);
    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
    await expect(page.getByTestId("nav-username")).toBeVisible();
  });
}

test("a 2xx login answer that is not an account shows an error instead of crashing", async ({
  page,
}) => {
  await page.route("**/api/auth/login", (route) =>
    route.fulfill({ status: 200, json: { ok: true } }),
  );
  await page.goto("/login");
  await page.getByLabel("Username").fill("someone");
  await page.getByLabel("Password").fill("some password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.locator(".form-error")).toHaveText(
    "The server sent an unexpected response. Try again.",
    { timeout: 30_000 },
  );
  await expect(page.getByRole("button", { name: "Log in" })).toBeEnabled();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Log in");
});

test.describe("time zone", () => {
  // Headless Chromium reports UTC by default; set another zone so the prefill is visible.
  test.use({ timezoneId: "America/New_York" });

  // v2 UI design (T41): the time zone is a field, filled in with the browser's zone; a zone this
  // browser does not know is refused on the field, and one only the API refuses becomes UTC in plain
  // sight, never behind the visitor's back.
  test("Register fills in the browser's time zone, refuses an unknown one on the field, and sends the one chosen", async ({
    page,
  }) => {
    const acct = makeAccount("tz");
    const sent: string[] = [];
    let first = true;
    await page.route("**/api/auth/register", async (route) => {
      sent.push((route.request().postDataJSON() as { timezone: string }).timezone);
      if (!first) return route.continue();
      first = false;
      // What the API answers when its runtime does not know a zone the browser offered.
      return route.fulfill({
        status: 400,
        json: {
          error: "validation_error",
          details: [{ path: "timezone", message: "unknown IANA time zone" }],
        },
      });
    });
    // The server renders the page in its own zone and the browser's is filled in after hydrating,
    // so React must report no mismatch: in words under next dev, as a minified error code (418, 423,
    // 425) in the production build the preview serves.
    const hydration: string[] = [];
    const mismatch = (t: string) =>
      /hydrat|react\.dev\/errors\/(418|423|425)|error #(418|423|425)/i.test(t);
    page.on("console", (m) => {
      if (m.type() === "error" && mismatch(m.text())) hydration.push(m.text());
    });
    page.on("pageerror", (e) => {
      if (mismatch(e.message)) hydration.push(e.message);
    });
    await page.goto("/register");
    const zone = page.getByLabel("Time zone");
    await expect(zone).toHaveValue("America/New_York", { timeout: 30_000 });
    await expect(zone).toHaveAccessibleDescription("Your day starts at midnight here.");
    // The field offers the suggestions, UTC among them though the browser's own list leaves it out.
    await expect(zone).toHaveAttribute("list", "timezone-options");
    await expect(page.locator("#timezone-options option[value='UTC']")).toHaveCount(1);
    await expect(page.locator("#timezone-options option[value='America/New_York']")).toHaveCount(1);
    await page.getByLabel("Username").fill(acct.username);
    await page.getByLabel("Email").fill(acct.email);
    await page.getByLabel("Password").fill(acct.password);

    // Empty, then not a zone at all: refused before any request.
    await zone.fill("");
    await page.getByRole("button", { name: "Register" }).click();
    await expect(page.locator("#field-timezone-error")).toHaveText("Enter a time zone.");
    const unknown =
      "healthEat does not know this time zone. Use a name from the suggestions, like Europe/London.";
    await zone.fill("Mars/Olympus");
    await page.getByRole("button", { name: "Register" }).click();
    await expect(page.locator("#field-timezone-error")).toHaveText(unknown);
    await expect(zone).toHaveAttribute("aria-invalid", "true");
    // Intl takes abbreviations and offsets, and would save "EST" as America/Panama (no daylight
    // saving): refused too.
    for (const typed of ["EST", "+05:30"]) {
      await zone.fill(typed);
      await page.getByRole("button", { name: "Register" }).click();
      await expect(page.locator("#field-timezone-error"), typed).toHaveText(unknown);
    }
    expect(sent).toEqual([]);

    // The browser's zone, refused by the API: its suggestions would offer that zone again, so UTC
    // is filled in and the field says so; nothing is sent until the visitor presses Register again.
    await zone.fill("America/New_York");
    await page.getByRole("button", { name: "Register" }).click();
    await expect(page.locator("#field-timezone-error")).toHaveText(
      "healthEat does not know America/New_York. UTC is filled in instead: press Register to use it, or pick another zone.",
      { timeout: 30_000 },
    );
    await expect(zone).toHaveValue("UTC");
    // Focus moves to the field, so a screen reader reads the new value and the message.
    await expect(zone).toBeFocused();
    expect(sent).toEqual(["America/New_York"]);
    await expect(page.getByTestId("nav-username")).toHaveCount(0);

    // Another zone goes through, and the account keeps it; the UTC message goes once it is replaced.
    await zone.fill("Europe/London");
    await expect(page.locator("#field-timezone-error")).toHaveCount(0);
    await page.getByRole("button", { name: "Register" }).click();
    await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });
    expect(sent).toEqual(["America/New_York", "Europe/London"]);
    const profile = await page.request.get("/api/users/me/profiles/member");
    expect(((await profile.json()) as { timezone: string }).timezone).toBe("Europe/London");
    expect(hydration).toEqual([]);
  });
});

test("Log in and Register link to each other in the design's words", async ({ page }) => {
  await page.goto("/login");
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Register" }).click();
  await expect(page).toHaveURL(/\/register$/, { timeout: 30_000 });
  await expect(main.locator(".form-footer")).toHaveText("Already registered? Log in");
  await main.getByRole("link", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(main.locator(".form-footer")).toHaveText("No account yet? Register");
});

test("Enter during the redirect after registering sends no second registration", async ({
  page,
}) => {
  const acct = makeAccount("dbl");
  let posts = 0;
  await page.route("**/api/auth/register", (route) => {
    posts += 1;
    return route.continue();
  });
  // Slow down the client navigation to "/" (its RSC request), widening the window between the 201
  // and leaving the page. If "/" was prefetched there is no request, and no window either.
  await page.route(/[?&]_rsc=/, async (route) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await route.continue().catch(() => undefined);
  });
  await page.goto("/register");
  await page.getByLabel("Username").fill(acct.username);
  await page.getByLabel("Email").fill(acct.email);
  await page.getByLabel("Password").fill(acct.password);
  const created = page.waitForResponse(
    (r) => r.url().endsWith("/api/auth/register") && r.status() === 201,
  );
  await page.getByLabel("Password").press("Enter"); // focus stays in the field
  await created;
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nav-username")).toHaveText(acct.username, { timeout: 30_000 });
  await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
  expect(posts).toBe(1);
});

// A submit before the page hydrates (slow network, JS failed or off) is a native form post. It must
// never put the password in the address bar, history, server logs or a Referer.
for (const path of ["/login", "/register"] as const) {
  test(`a native submit on ${path} keeps the password out of the URL`, async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(path);
    if (path === "/register") await page.fill("#field-email", "nojs@example.com");
    await page.fill("#field-username", "nojs_user");
    await page.fill("#field-password", "not-a-real-password-1");
    await Promise.all([page.waitForLoadState("load"), page.click('button[type="submit"]')]);
    expect(page.url()).not.toContain("password");
    expect(page.url()).not.toContain("not-a-real-password-1");
    await context.close();
  });
}

// T48: the rubric's field rules: every field has a placeholder, and a password is never shown unless
// the visitor asks (a button, so `getByLabel("Password")` still finds only the field).
test("login and register: every field has a placeholder, and the password shows only when asked", async ({
  page,
}) => {
  for (const path of ["/login", "/register"]) {
    await page.goto(path);
    const password = page.getByLabel("Password");
    await expect(password).toBeVisible({ timeout: 30_000 });
    await expectPlaceholders(page);
    await password.fill("a secret value");
    await expect(password).toHaveAttribute("type", "password");
    // Shown or not, no capitalising, autocorrect or cloud spellcheck on a password.
    await expect(password).toHaveAttribute("autocapitalize", "none");
    await expect(password).toHaveAttribute("spellcheck", "false");
    const show = page.getByRole("button", { name: "Show password" });
    // The button's words carry the state; aria-pressed besides would say it twice.
    await expect(show).not.toHaveAttribute("aria-pressed");
    await show.click();
    await expect(password).toHaveAttribute("type", "text");
    await expect(password).toHaveValue("a secret value");
    const hide = page.getByRole("button", { name: "Hide password" });
    await hide.click();
    await expect(password).toHaveAttribute("type", "password");
  }

  // A shown password is hidden again when its form is sent, so no browser keeps it from a text field.
  await page.goto("/login");
  await page.getByLabel("Username").fill(makeAccount("nobody").username);
  const typed = page.getByLabel("Password");
  await typed.fill("not the password");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(typed).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(typed).toHaveAttribute("type", "password");
  await expect(page.getByRole("button", { name: "Show password" })).toBeVisible();
});
