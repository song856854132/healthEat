"use client";

import Link from "next/link";
import { ROLES } from "@healtheat/shared";
import type { PublicProfileView as Profile, Role } from "@healtheat/shared";
import { formatDay } from "../../lib/home";
import { getPublicProfile } from "../../lib/profiles";
import { ROLE_LABELS, orderedRoles } from "../../lib/roles";
import { LoadError, useLoad } from "../../use-load";
import styles from "../profile.module.css";

// The public profile (T47). It shows what the API makes public and nothing else: the API also sends the
// owner their private fields (`private`), and this page leaves them out so the owner sees what others see.

export function PublicProfileView({ username }: { username: string }) {
  const [load, retry] = useLoad((signal) => getPublicProfile(username, signal), username);
  return (
    <main>
      <h1 className={styles.name}>{username}</h1>
      {load.kind === "loading" ? (
        <p className="hint" role="status">
          Loading…
        </p>
      ) : load.kind === "error" && load.failure.error === "user_not_found" ? (
        <p data-testid="public-missing">
          There is no account named <strong>{username}</strong>; it may have been deleted.{" "}
          <Link href="/">Home</Link>
        </p>
      ) : load.kind === "error" ? (
        <LoadError failure={load.failure} retry={retry} testId="public-error" />
      ) : (
        <Details profile={load.data} />
      )}
    </main>
  );
}

/** Public roles only: Admin is never shown on a public profile, the owner's own included. */
function publicRoles(roles: readonly string[]): Role[] {
  const known = roles.filter((r): r is Role => (ROLES as readonly string[]).includes(r));
  return orderedRoles(known).filter((r) => r !== "admin");
}

function Details({ profile }: { profile: Profile }) {
  const curator = profile.curator;
  return (
    <>
      {profile.self ? (
        <p className="hint" data-testid="public-self">
          This is your public profile, as anyone sees it. Edit your details on{" "}
          <Link href="/profile">your profile</Link>.
        </p>
      ) : null}
      <section aria-labelledby="public-heading">
        <h2 id="public-heading">Profile</h2>
        <dl className={styles.facts} data-testid="public-facts">
          <dt>Roles</dt>
          <dd>
            {publicRoles(profile.roles)
              .map((r) => ROLE_LABELS[r])
              .join(", ")}
          </dd>
          <dt>Member since</dt>
          <dd>
            <time dateTime={profile.memberSince}>{formatDay(profile.memberSince)}</time>
          </dd>
          {profile.phone ? (
            <>
              <dt>Phone</dt>
              <dd>{profile.phone}</dd>
            </>
          ) : null}
        </dl>
      </section>
      {curator ? (
        <section aria-labelledby="public-curator-heading" data-testid="public-curator">
          <h2 id="public-curator-heading">Curator</h2>
          {curator.credentials || curator.bio || curator.specialties.length > 0 ? (
            <dl className={styles.facts}>
              {curator.credentials ? (
                <>
                  <dt>Credentials</dt>
                  <dd>{curator.credentials}</dd>
                </>
              ) : null}
              {curator.bio ? (
                <>
                  <dt>About</dt>
                  <dd className={styles.bio}>{curator.bio}</dd>
                </>
              ) : null}
              {curator.specialties.length > 0 ? (
                <>
                  <dt>Specialties</dt>
                  <dd>{curator.specialties.join(", ")}</dd>
                </>
              ) : null}
            </dl>
          ) : (
            <p className="hint">No curator details yet.</p>
          )}
        </section>
      ) : null}
    </>
  );
}
