#!/usr/bin/env node
// Local stand-in for a Vercel preview, started by Playwright (playwright.config.ts `webServer`) when
// BASE_URL is unset: an in-memory MongoDB, the Express API on API_PORT (4100) and the Next.js dev server
// on WEB_PORT (3100) with its /api/* rewrite pointing at that API. Same shape as production (browser -> web
// origin -> proxy -> API), minus https, so the e2e specs run on a laptop and in the pregate without a
// deployment. In CI, BASE_URL names the preview and this script is not used.
//
// Lifecycle: Playwright sends SIGTERM to this process group when the run ends (playwright.config.ts
// `gracefulShutdown`); the children are stopped, the MongoDB is stopped and its data directory removed.
// That directory is named after this process (healtheat-e2e-<pid>-*), so a run that was killed anyway
// (SIGKILL, a crash, the VM stopping) is swept by the next one: about 200 MB each on the VM's /tmp
// tmpfs otherwise (#44). Other mongo-mem-* directories are left alone: the API tests make those too,
// possibly at this very moment. Nothing here is reachable from outside the machine.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MongoMemoryServer } from "mongodb-memory-server";
import { runDirPrefix, sweepStaleDirs } from "./sweep-stale.mjs";

// Not 3000/4000: a developer's own `dev:web`/`dev:api` (possibly pointed at Atlas) must never be
// mistaken for this throwaway stack; playwright.config.ts derives its baseURL from WEB_PORT.
const WEB_PORT = process.env.WEB_PORT ?? "3100";
const API_PORT = process.env.API_PORT ?? "4100";
const log = (m) => process.stdout.write(`[e2e-stack] ${m}\n`);

// Data directories of earlier runs whose process is gone: this user's only (sweep-stale.mjs).
sweepStaleDirs(tmpdir(), { log });

const dbPath = mkdtempSync(join(tmpdir(), runDirPrefix(process.pid)));
const children = [];
let mongod;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    if (c.pid && c.exitCode === null) {
      try {
        c.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
  await mongod?.stop().catch(() => undefined);
  // MongoMemoryServer removes a dbPath it was given only when stopped with `force`: this one is ours.
  try {
    rmSync(dbPath, { recursive: true, force: true });
  } catch (e) {
    log(`could not remove ${dbPath} (${e.message}); the next run sweeps it`);
  }
  process.exit(code);
}
// From here on a stop removes the data directory as far as it can. A stop that arrives while MongoDB is
// still starting cannot wait for that mongod, so anything it is still writing is left for the next run's
// sweep.
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(sig, () => void stop(0));

// No unix socket: MongoMemoryServer connects over TCP, and a killed mongod would leave
// /tmp/mongodb-<port>.sock behind, outside the swept directory (#44).
try {
  mongod = await MongoMemoryServer.create({ instance: { dbPath, args: ["--nounixsocket"] } });
} catch (e) {
  log(`mongodb did not start (${e.message})`);
  await stop(1);
}
log(`mongodb ${mongod.getUri()} (data in ${dbPath})`);

function run(name, cmd, args, env, cwd) {
  // Direct binaries, no npm/sh wrapper and no detaching: Playwright kills this process tree when the
  // run ends, and a wrapper or a separate process group would let a server outlive it.
  const child = spawn(cmd, args, { stdio: "inherit", cwd, env: { ...process.env, ...env } });
  child.on("exit", (code, signal) => {
    if (!stopping) {
      log(`${name} exited (${signal ?? code}); stopping the stack`);
      void stop(1);
    }
  });
  children.push(child);
  return child;
}

const bin = (name) => fileURLToPath(new URL(`../../node_modules/.bin/${name}`, import.meta.url));
run("api", bin("tsx"), ["apps/api/src/index.ts"], {
  PORT: API_PORT,
  NODE_ENV: "development",
  MONGODB_URI: mongod.getUri(),
  MONGODB_DB: "healtheat_e2e",
  // SESSION_SECRET stays unset: the API uses its local placeholder (env.ts) on a non-deployed run.
});
run(
  "web",
  bin("next"),
  ["dev", "--port", WEB_PORT],
  { API_ORIGIN: `http://localhost:${API_PORT}` },
  fileURLToPath(new URL("../../apps/web", import.meta.url)),
);
log(`web http://localhost:${WEB_PORT} -> api http://localhost:${API_PORT}`);
