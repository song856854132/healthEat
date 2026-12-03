import { expect, test } from "@playwright/test";

// Acceptance tests for plan task T1 (proxy spike). BASE_URL is the Next.js origin; every
// request here goes through the /api/* rewrite to Express. The spike's test panel left Home in
// T46, so these call the proxy directly; the cookie test still uses the browser's own fetch.

test("Home has no proxy test panel, and health comes back through the proxy", async ({
  page,
  request,
}) => {
  await page.goto("/");
  // Home's h1 follows the session check, so allow the API's cold start.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Eat well across the week", {
    timeout: 30_000,
  });
  await expect(
    page.getByRole("heading", { name: "API through the same-origin proxy" }),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Set cookie" })).toHaveCount(0);

  const res = await request.get("/api/health");
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as { ok: boolean; service: string };
  expect(body.ok).toBe(true);
  expect(body.service).toBe("healtheat-api");
});

test("Set-Cookie from Express is honoured on the web origin", async ({ page, context }) => {
  await page.goto("/");
  const call = (method: "GET" | "POST", path: string, body?: unknown) =>
    page.evaluate(
      async ([m, p, b]) => {
        const r = await fetch(p, {
          method: m,
          cache: "no-store",
          headers: b === undefined ? undefined : { "content-type": "application/json" },
          body: b === undefined ? undefined : JSON.stringify(b),
        });
        return { status: r.status, json: (await r.json()) as { name?: string | null } };
      },
      [method, path, body] as const,
    );
  const whoami = async () => (await call("GET", "/api/spike/whoami")).json.name ?? "anonymous";

  expect(await whoami()).toBe("anonymous");
  expect((await call("POST", "/api/spike/login", { name: "spike-user" })).status).toBe(200);
  const cookies = await context.cookies();
  const spike = cookies.find((c) => c.name === "he_spike");
  expect(spike, "cookie stored by the browser for the web origin").toBeTruthy();
  expect(spike?.httpOnly).toBe(true);
  expect(await whoami()).toBe("spike-user");
  // Reload: the cookie must come back on the next request.
  await page.reload();
  expect(await whoami()).toBe("spike-user");
  expect((await call("POST", "/api/spike/logout")).status).toBe(200);
  expect(await whoami()).toBe("anonymous");
});

test("a 65 s request completes through the proxy", async ({ request }) => {
  test.slow();
  const started = Date.now();
  const res = await request.get("/api/spike/slow?seconds=65", { timeout: 110_000 });
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as { ok: boolean; waitedMs: number };
  expect(body.ok).toBe(true);
  expect(body.waitedMs).toBeGreaterThanOrEqual(65_000);
  expect(Date.now() - started).toBeGreaterThanOrEqual(65_000);
});
