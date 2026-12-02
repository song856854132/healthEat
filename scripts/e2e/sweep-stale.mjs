// The local e2e stack's MongoDB data directories (#44): each run names its directory after its own process
// (`healtheat-e2e-<pid>-*` in the temp dir), so a run that was killed anyway (SIGKILL, a crash, the VM
// stopping) can be swept by the next one. Only this user's directories whose process is gone are removed:
// another run may be live, and other `mongo-mem-*` directories belong to the API tests.
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

export const PREFIX = "healtheat-e2e-";

/** The start of a run's data directory name; `mkdtempSync` adds the random tail. The sweep parses it back. */
export function runDirPrefix(pid) {
  return `${PREFIX}${pid}-`;
}

/** True while a process with this id runs (a process of another user counts as running). */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

/**
 * Removes the directories in `root` named like `runDirPrefix(pid)` whose pid is a positive integer, whose
 * process is gone and which `uid` owns. Anything else is left alone, a symlink included: the entry itself
 * is checked, never what it points at. Returns the removed paths.
 */
export function sweepStaleDirs(
  root,
  { prefix = PREFIX, isAlive = alive, uid = process.getuid?.(), log = () => {} } = {},
) {
  const removed = [];
  for (const name of readdirSync(root)) {
    if (!name.startsWith(prefix)) continue;
    const pid = Number(name.slice(prefix.length).split("-")[0]);
    if (!Number.isInteger(pid) || pid <= 0 || isAlive(pid)) continue;
    const dir = join(root, name);
    try {
      const entry = lstatSync(dir);
      if (!entry.isDirectory() || (uid !== undefined && entry.uid !== uid)) continue;
      rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
      log(`removed ${dir}, left by an earlier run`);
    } catch (e) {
      // Gone already: another sweep got there first. Anything else is a leak worth seeing (#44).
      if (e.code !== "ENOENT") log(`could not remove ${dir} (${e.code ?? e.message})`);
    }
  }
  return removed;
}
