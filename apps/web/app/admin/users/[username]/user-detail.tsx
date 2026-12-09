"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { AdminUserDetail, Role } from "@healtheat/shared";
import { useAuth } from "../../../auth-context";
import { confirmSession } from "../../../profile/session";
import { Field } from "../../../field";
import { RoleGate } from "../../../role-gate";
import { deleteUser, getUser, setRoles, setStatus } from "../../../lib/admin";
import { formatDay } from "../../../lib/home";
import { ROLE_LABELS, orderedRoles } from "../../../lib/roles";
import { LoadError, useLoad } from "../../../use-load";
import styles from "../../../manage.module.css";

// One account as an Admin manages it (design doc, Pages table; D18): its account fields and which role
// profiles exist (never logs), Curator and Admin grants, suspend or reactivate, and delete with the same
// cascade as a self-delete. The API refuses an Admin's own suspension, deletion and Admin revoke, and
// any change that would leave no usable Admin; the page says why rather than hiding the controls.

const GRANTABLE: Role[] = ["curator", "admin"];

export function UserDetail({ username }: { username: string }) {
  return (
    <RoleGate role="admin" title={username}>
      {(me) => <Account username={username} self={me.user.username === username} />}
    </RoleGate>
  );
}

function Account({ username, self }: { username: string; self: boolean }) {
  const [load, retry] = useLoad((signal) => getUser(username, signal), username);
  // The account as the last write answered it; the loaded copy until then.
  const [written, setWritten] = useState<AdminUserDetail | null>(null);
  const [deleted, setDeleted] = useState(false);
  const detail = written ?? (load.kind === "done" ? load.data : null);

  if (deleted)
    return (
      <main className={styles.view}>
        <h1>Account deleted</h1>
        <p role="status" data-testid="user-deleted">
          {username}’s account, profiles, logs and allergen settings have been deleted, and its
          sessions ended.
        </p>
        <p>
          <Link href="/admin/users">Back to Users</Link>
        </p>
      </main>
    );

  return (
    <main className={styles.view}>
      <p>
        <Link href="/admin/users">← Users</Link>
      </p>
      <h1>{username}</h1>
      {detail ? (
        <>
          <Facts detail={detail} self={self} />
          <Roles detail={detail} self={self} onWritten={setWritten} />
          <Status detail={detail} self={self} onWritten={setWritten} />
          <Delete username={username} self={self} onDeleted={() => setDeleted(true)} />
        </>
      ) : load.kind === "loading" ? (
        <p className={styles.status} role="status">
          Loading…
        </p>
      ) : load.kind === "error" && load.failure.error === "not_found" ? (
        <p data-testid="user-missing">
          There is no account named <strong>{username}</strong>; it may have been deleted.{" "}
          <Link href="/admin/users">Back to Users</Link>
        </p>
      ) : load.kind === "error" ? (
        <LoadError failure={load.failure} retry={retry} testId="user-error" />
      ) : null}
    </main>
  );
}

function Facts({ detail, self }: { detail: AdminUserDetail; self: boolean }) {
  const { user, profiles } = detail;
  const held = orderedRoles(user.roles);
  return (
    <section aria-labelledby="account-heading" data-testid="user-facts">
      <h2 id="account-heading">Account{self ? " (you)" : ""}</h2>
      <dl className={styles.facts}>
        <dt>Email</dt>
        <dd>{user.email}</dd>
        <dt>Roles</dt>
        <dd data-testid="user-roles">{held.map((r) => ROLE_LABELS[r]).join(", ")}</dd>
        <dt>Viewing as</dt>
        <dd>{ROLE_LABELS[user.activeRole]}</dd>
        <dt>Status</dt>
        <dd data-testid="user-status">
          {user.status === "active" ? "Active" : "Suspended"}
          {user.deletionPending ? " · deletion pending (finishes at its next login or delete)" : ""}
        </dd>
        <dt>Joined</dt>
        <dd>
          <time dateTime={user.createdAt}>{formatDay(user.createdAt)}</time>
        </dd>
        <dt>Privacy notice</dt>
        <dd>
          {user.privacyAckAt ? (
            <>
              acknowledged <time dateTime={user.privacyAckAt}>{formatDay(user.privacyAckAt)}</time>
            </>
          ) : (
            "not acknowledged"
          )}
        </dd>
        <dt>Profiles</dt>
        <dd>
          {(Object.keys(profiles) as Role[])
            .filter((k) => profiles[k])
            .map((k) => ROLE_LABELS[k])
            .join(", ") || "none"}
        </dd>
      </dl>
      <p className={styles.note}>
        The username never changes. Admins see account fields only, never logs or allergen settings.
      </p>
    </section>
  );
}

const ROLES_MOVED =
  "Another Admin changed this account's roles since you opened it. Nothing was saved; the roles below are as stored now. Make your change again.";

const REUSED =
  "This account was deleted and its username registered again by someone else. Nothing was saved; reload the page to see the new account.";

const sameRoles = (a: readonly Role[], b: readonly Role[]) =>
  orderedRoles(a).join() === orderedRoles(b).join();

/** What each role does, on its row. */
const ROLE_HINTS: Record<Role, string> = {
  member: "Every account is a Member: it logs meals and sees its own week.",
  curator: "Edits the allergen dictionary.",
  admin: "Manages accounts.",
};

/**
 * Grant or revoke Curator and Admin, one role a press (v2 UI design, artboard "16. User detail"; T43);
 * Member is implicit for every account (RoleUpdateInput). The PUT replaces the whole role set, and the
 * API only catches a change made during its own request, so each press reads the account again first:
 * a role another Admin granted or revoked after this page loaded is not undone (a change landing
 * between that read and the PUT still can be: closing it needs an expected-roles check in the API,
 * lane A). The read also checks it is the same account (a deleted username can be registered again),
 * and the session is still the Admin this page was opened by. Admin itself asks for a confirmation.
 */
function Roles({
  detail,
  self,
  onWritten,
}: {
  detail: AdminUserDetail;
  self: boolean;
  onWritten: (d: AdminUserDetail) => void;
}) {
  const { me, recheck } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, setPending] = useState<Role | null>(null);
  // Admin is granted or revoked in two steps: the row's button arms it, Confirm sends it.
  const [confirming, setConfirming] = useState<Role | null>(null);
  const busy = useRef(false);
  const buttons = useRef<Partial<Record<Role, HTMLButtonElement | null>>>({});
  // The role whose button was pressed: once the save ends and the buttons are enabled again (after
  // the commit, not in a timer that can run before it), focus goes back to it.
  const pressed = useRef<Role | null>(null);
  useEffect(() => {
    if (pending !== null || pressed.current === null) return;
    buttons.current[pressed.current]?.focus();
    pressed.current = null;
  }, [pending]);
  const held = new Set(detail.user.roles);

  async function toggle(role: Role) {
    if (busy.current) return;
    busy.current = true;
    setPending(role);
    setConfirming(null);
    setError(null);
    setDone(null);
    const granting = !held.has(role);
    try {
      const switched = await confirmSession(recheck, me?.user.username ?? "");
      if (switched) {
        setError(switched);
        return;
      }
      const fresh = await getUser(detail.user.username);
      if (!fresh.ok) {
        setError(fresh.failure.message);
        return;
      }
      if (fresh.data.user.createdAt !== detail.user.createdAt) {
        setError(REUSED);
        return;
      }
      if (!sameRoles(fresh.data.user.roles, detail.user.roles)) {
        onWritten(fresh.data);
        // Another Admin already made this very change: say so, not "make your change again" (one
        // press of the button now in that place would undo it).
        if (fresh.data.user.roles.includes(role) === granting)
          setDone(
            `${ROLE_LABELS[role]} is already ${granting ? "granted" : "revoked"} (another Admin did it).`,
          );
        else setError(ROLES_MOVED);
        // Another Admin changed your own roles: the nav's view switch must follow.
        if (self) void recheck();
        return;
      }
      const next = granting
        ? [...detail.user.roles, role]
        : detail.user.roles.filter((r) => r !== role);
      const result = await setRoles(detail.user.username, orderedRoles(["member", ...next]));
      if (result.ok) {
        onWritten(result.data);
        setDone(`${ROLE_LABELS[role]} ${granting ? "granted" : "revoked"}.`);
        // Your own roles changed: the nav's view switch must follow.
        if (self) void recheck();
      } else setError(result.failure.message);
    } finally {
      busy.current = false;
      // The pressed button was disabled while saving, which drops focus: the effect gives it back.
      pressed.current = role;
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="roles-heading" data-testid="user-role-form">
      <h2 id="roles-heading">Roles</h2>
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}
      <ul className={styles.roleRows}>
        <li className={styles.roleRow} data-testid="role-member">
          <span className={styles.roleName}>
            <strong>{ROLE_LABELS.member}</strong>
            <span className={styles.roleHint}>{ROLE_HINTS.member}</span>
          </span>
        </li>
        {GRANTABLE.map((r) => {
          const has = held.has(r);
          const ownAdmin = self && r === "admin" && has;
          const action = `${has ? "Revoke" : "Grant"} ${ROLE_LABELS[r]}`;
          return (
            <li key={r} className={styles.roleRow} data-testid={`role-${r}`}>
              <span className={styles.roleName}>
                <strong>{ROLE_LABELS[r]}</strong>
                <span className={styles.roleHint}>{ROLE_HINTS[r]}</span>
              </span>
              <span className={styles.roleState}>{has ? "Granted" : "Not granted"}</span>
              <span className={styles.roleAction}>
                <button
                  type="button"
                  ref={(el) => {
                    buttons.current[r] = el;
                  }}
                  // A double click's second click would undo the first once its label has flipped.
                  onClick={(e) => {
                    if (e.detail > 1) return;
                    if (r === "admin") setConfirming(confirming === "admin" ? null : "admin");
                    else void toggle(r);
                  }}
                  aria-expanded={r === "admin" ? confirming === "admin" : undefined}
                  disabled={pending !== null || ownAdmin}
                  aria-busy={pending === r || undefined}
                  aria-describedby={ownAdmin ? "own-admin-note" : undefined}
                >
                  {pending === r ? `${has ? "Revoking" : "Granting"} ${ROLE_LABELS[r]}…` : action}
                </button>
              </span>
              {r === "admin" && confirming === "admin" ? (
                <div className={styles.roleNote} data-testid="admin-confirm">
                  <p>
                    {has
                      ? `Revoke Admin from ${detail.user.username}? They will no longer manage accounts.`
                      : `Grant Admin to ${detail.user.username}? An Admin can suspend, delete and change the roles of every account, other Admins included.`}
                  </p>
                  <button type="button" onClick={() => void toggle("admin")}>
                    {has ? "Confirm: revoke Admin" : "Confirm: grant Admin"}
                  </button>{" "}
                  <button type="button" onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </div>
              ) : null}
              {ownAdmin ? (
                <p id="own-admin-note" className={styles.roleNote}>
                  You cannot remove Admin from your own account. Grant Admin to another account, and
                  ask that Admin to do it.
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
      {/* Always in the page, so a screen reader hears the text when it changes. */}
      <p role="status" className="hint" data-testid="role-done">
        {done}
      </p>
      <p className={styles.note}>
        A revoked role keeps its profile; if it was the account’s view, the account goes back to the
        Member view.
      </p>
    </section>
  );
}

/** Suspend (the account's sessions end at once and it cannot log in) or reactivate. */
function Status({
  detail,
  self,
  onWritten,
}: {
  detail: AdminUserDetail;
  self: boolean;
  onWritten: (d: AdminUserDetail) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const suspended = detail.user.status === "suspended";

  async function onClick() {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await setStatus(detail.user.username, suspended ? "active" : "suspended");
      if (result.ok) onWritten(result.data);
      else setError(result.failure.message);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <section aria-labelledby="status-heading" data-testid="user-status-form">
      <h2 id="status-heading">Status</h2>
      <p>
        {suspended
          ? "This account is suspended: it cannot log in. Reactivating lets it log in again."
          : "Suspending ends this account’s sessions at once and stops it logging in, until reactivated."}
      </p>
      {error ? (
        <p role="alert" className="form-error">
          {error}
        </p>
      ) : null}
      <div className={styles.actions}>
        <button
          type="button"
          onClick={() => void onClick()}
          disabled={pending || (self && !suspended)}
          aria-busy={pending || undefined}
        >
          {pending ? "Saving…" : suspended ? "Reactivate account" : "Suspend account"}
        </button>
        {self && !suspended ? (
          <span className="hint">You cannot suspend your own account.</span>
        ) : null}
      </div>
    </section>
  );
}

/** Delete with confirmation: typing the username arms the button; the same cascade as a self-delete. */
function Delete({
  username,
  self,
  onDeleted,
}: {
  username: string;
  self: boolean;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const confirmed = typed.trim().toLowerCase() === username;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current || !confirmed) return;
    busy.current = true;
    setPending(true);
    setError(null);
    const result = await deleteUser(username);
    // A 404 means another Admin deleted it first: the account is gone either way.
    if (result.ok || result.failure.error === "not_found") {
      onDeleted();
      return;
    }
    setError(result.failure.message);
    busy.current = false;
    setPending(false);
  }

  return (
    <section aria-labelledby="delete-heading" className={styles.danger}>
      <h2 id="delete-heading">Delete account</h2>
      {self ? (
        <p>
          You cannot delete your own account here. Use{" "}
          <Link href="/profile">Delete account on your profile</Link> instead.
        </p>
      ) : (
        <>
          <p>
            Deleting removes the account, all its profiles, every food log entry and its allergen
            settings, and ends its sessions. It cannot be undone.
          </p>
          {open ? (
            <form className={styles.form} onSubmit={onSubmit} noValidate>
              {error ? (
                <p role="alert" className="form-error">
                  {error}
                </p>
              ) : null}
              <Field
                name="confirm-username"
                placeholder="The account's username"
                label={`Type the username (${username}) to confirm`}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
              />
              <div className={styles.actions}>
                <button
                  type="submit"
                  className={styles.deleteButton}
                  disabled={!confirmed || pending}
                  aria-busy={pending || undefined}
                >
                  {pending ? "Deleting…" : `Delete ${username} permanently`}
                </button>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    setOpen(false);
                    setTyped("");
                    setError(null);
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button type="button" onClick={() => setOpen(true)}>
              Delete account…
            </button>
          )}
        </>
      )}
    </section>
  );
}
