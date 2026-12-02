import { defineConfig } from "@playwright/test";

// CI sets BASE_URL to the Vercel preview. Without it (a laptop, the pregate) Playwright starts the
// local stack in scripts/e2e/local-stack.mjs: in-memory MongoDB, API on 4100, web on 3100 with the
// rewrite pointing at that API. Its own ports and no server reuse: a developer's dev:web/dev:api on
// 3000/4000 (possibly pointed at Atlas) must never receive the throwaway e2e accounts. Set BASE_URL
// yourself to test an already-running stack or a deployment.
const webPort = process.env.WEB_PORT ?? "3100";
const baseURL = process.env.BASE_URL ?? `http://localhost:${webPort}`;
const localStack = process.env.BASE_URL
  ? undefined
  : {
      command: "node scripts/e2e/local-stack.mjs",
      url: `${baseURL}/api/health`, // through the rewrite: both servers are up when this answers
      timeout: 180_000,
      reuseExistingServer: false,
      stdout: "pipe" as const,
      stderr: "pipe" as const,
      // SIGTERM, not Playwright's default SIGKILL, so local-stack.mjs stops MongoDB and removes its data
      // directory (#44); SIGKILL follows if it has not exited within the timeout.
      gracefulShutdown: { signal: "SIGTERM" as const, timeout: 15_000 },
    };

export default defineConfig({
  testDir: "./e2e",
  timeout: 120_000,
  // On the local stack assertions wait up to 15 s, not Playwright's 5 s: after a link click the app router
  // changes the URL only once the new page has rendered, and next dev builds pages on first use, which took
  // over 5 s late in a full run, failing `toHaveURL` checks that pass on their own. With BASE_URL set (CI's
  // preview, a production build with no such cost) it stays 5 s, so a page that got slower still fails
  // there; a BASE_URL pointed at your own next dev server gets the same 5 s.
  expect: { timeout: process.env.BASE_URL ? 5_000 : 15_000 },
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    // Local Ubuntu hosts with the AppArmor userns restriction cannot start Chromium's sandbox;
    // CI runners can. Set PW_NO_SANDBOX=1 locally if the browser fails to launch.
    chromiumSandbox: process.env.PW_NO_SANDBOX !== "1",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: localStack,
});
