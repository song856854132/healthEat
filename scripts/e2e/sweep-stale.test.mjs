import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PREFIX, alive, runDirPrefix, sweepStaleDirs } from "./sweep-stale.mjs";

// The sweep runs `rm -r` in the shared temp dir at every local e2e start (#44): each rule that keeps it
// away from live or foreign data gets a case here, on a throwaway root.
const roots = [];
function root(...names) {
  const dir = mkdtempSync(join(tmpdir(), "sweep-stale-test-"));
  roots.push(dir);
  for (const name of names) mkdirSync(join(dir, name));
  return dir;
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("sweepStaleDirs", () => {
  it("removes only prefixed directories whose process is gone", () => {
    const dir = root(
      "healtheat-e2e-111-a", // dead: removed
      "healtheat-e2e-222-b", // alive: kept
      "mongo-mem-111", // the API tests' directories: never ours
      "other-app-tmp_333-x", // a foreign name that would parse as dead pid 333 without the prefix check
      "healtheat-e2e-notapid-c", // no pid
      "healtheat-e2e-0-d", // not a process
    );
    const removed = sweepStaleDirs(dir, { prefix: PREFIX, isAlive: (pid) => pid === 222 });
    expect(removed).toEqual([join(dir, "healtheat-e2e-111-a")]);
    expect(existsSync(join(dir, "healtheat-e2e-111-a"))).toBe(false);
    for (const kept of [
      "healtheat-e2e-222-b",
      "mongo-mem-111",
      "other-app-tmp_333-x",
      "healtheat-e2e-notapid-c",
      "healtheat-e2e-0-d",
    ]) {
      expect(existsSync(join(dir, kept)), kept).toBe(true);
    }
  });

  it("reads back the stack's own directory names: kept while the run lives, swept once it is gone", () => {
    const dir = root();
    const live = mkdtempSync(join(dir, runDirPrefix(process.pid)));
    const dead = mkdtempSync(join(dir, runDirPrefix(424242)));
    const removed = sweepStaleDirs(dir, { isAlive: (pid) => pid === process.pid });
    expect(removed).toEqual([dead]);
    expect(existsSync(live)).toBe(true);
  });

  it("never follows a planted link to what it points at", () => {
    const dir = root();
    const target = root("victim");
    writeFileSync(join(target, "victim", "keep"), "keep");
    symlinkSync(join(target, "victim"), join(dir, "healtheat-e2e-111-a"));
    const removed = sweepStaleDirs(dir, { isAlive: () => false });
    expect(removed).toEqual([]);
    expect(existsSync(join(target, "victim", "keep"))).toBe(true);
  });

  // Root ignores directory permissions, so the failure cannot be produced there.
  it.skipIf(process.getuid?.() === 0)(
    "logs a removal that fails, instead of leaking quietly",
    () => {
      const dir = root("healtheat-e2e-111-a");
      writeFileSync(join(dir, "healtheat-e2e-111-a", "data"), "x");
      const lines = [];
      chmodSync(dir, 0o555); // the entry cannot be unlinked from a read-only parent: EACCES
      try {
        const removed = sweepStaleDirs(dir, { isAlive: () => false, log: (m) => lines.push(m) });
        expect(removed).toEqual([]);
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(lines).toEqual([`could not remove ${join(dir, "healtheat-e2e-111-a")} (EACCES)`]);
    },
  );

  it("leaves a dead run's directory that another user owns", () => {
    const dir = root("healtheat-e2e-111-a");
    const removed = sweepStaleDirs(dir, { prefix: PREFIX, isAlive: () => false, uid: -1 });
    expect(removed).toEqual([]);
    expect(existsSync(join(dir, "healtheat-e2e-111-a"))).toBe(true);
  });
});

describe("alive", () => {
  it("is true for this process and false for a pid nothing uses", () => {
    expect(alive(process.pid)).toBe(true);
    expect(alive(2 ** 22 + 7)).toBe(false); // above Linux's default pid_max ceiling
  });
});
