"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { LogEntryView } from "@healtheat/shared";
import { foodHref } from "../lib/foods";
import { shortDate } from "../lib/home";
import { MEAL_LABELS, addDays, formatGrams, listLogs, memberTimeZone, todayIn } from "../lib/logs";
import { LoadError, useLoad } from "../use-load";
import { scrollToProfileAnchor } from "./anchor";
import styles from "./profile.module.css";

// The account's own data on /profile (T47; the course rubric asks the profile to list the user's data
// with links): the newest log entries and the foods logged most, over the member's last 30 days. Each
// food links to its Details page and each date to that day's log. Read only; editing stays on /log.

const DAYS = 30;
const RECENT = 10;
const TOP = 5;

async function loadActivity(signal: AbortSignal) {
  const zone = await memberTimeZone(signal);
  if (!zone.ok) return zone;
  const today = todayIn(zone.data);
  return listLogs({ from: addDays(today, -(DAYS - 1)), to: today }, signal);
}

/** Foods by how often they were logged, then by name; at most `TOP`. */
function topFoods(entries: readonly LogEntryView[]) {
  const counts = new Map<number, { fdcId: number; name: string; times: number }>();
  for (const e of entries) {
    const row = counts.get(e.fdcId) ?? {
      fdcId: e.fdcId,
      name: e.description ?? `Food ${e.fdcId}`,
      times: 0,
    };
    row.times += 1;
    counts.set(e.fdcId, row);
  }
  return [...counts.values()]
    .sort((a, b) => b.times - a.times || a.name.localeCompare(b.name))
    .slice(0, TOP);
}

export function ActivitySection({ username }: { username: string }) {
  const [state, retry] = useLoad(loadActivity, username);
  const scrolled = useRef(false);
  useEffect(() => {
    if (state.kind !== "done" || scrolled.current) return;
    scrolled.current = true;
    scrollToProfileAnchor("activity");
  }, [state.kind]);
  return (
    <section id="activity" aria-labelledby="activity-heading" data-testid="profile-activity">
      <h2 id="activity-heading">Your activity</h2>
      {state.kind === "loading" ? (
        <p className="hint" role="status">
          Loading…
        </p>
      ) : state.kind === "error" ? (
        <LoadError
          lead="Your logs could not be loaded."
          failure={state.failure}
          retry={retry}
          testId="activity-error"
        />
      ) : (
        <Activity entries={state.data.entries} />
      )}
    </section>
  );
}

function Activity({ entries }: { entries: readonly LogEntryView[] }) {
  // The API answers oldest first, by day and then by meal (breakfast to snack); reversed, the latest day
  // and its latest meal come first.
  const recent = [...entries].reverse().slice(0, RECENT);
  const top = topFoods(entries);
  return (
    <>
      <h3>Recent logs</h3>
      <div data-testid="recent-logs">
        {recent.length === 0 ? (
          <p className="hint">
            No meals logged in the last {DAYS} days. <Link href="/search">Search foods</Link> or
            open <Link href="/log">today’s day log</Link>.
          </p>
        ) : (
          <ul className={styles.rows}>
            {recent.map((e) => (
              <li key={e.id}>
                <Link href={foodHref(e.fdcId)}>{e.description ?? `Food ${e.fdcId}`}</Link>
                <span className="hint">
                  <Link href={`/log/${e.date}`}>{shortDate(e.date)}</Link> · {MEAL_LABELS[e.meal]} ·{" "}
                  <span className={styles.num}>{formatGrams(e.grams)} g</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {top.length > 0 ? (
        <>
          <h3>Foods you log most</h3>
          <ol className={styles.rows} data-testid="top-foods">
            {top.map((f) => (
              <li key={f.fdcId}>
                <Link href={foodHref(f.fdcId)}>{f.name}</Link>
                <span className={`hint ${styles.num}`}>
                  {f.times} {f.times === 1 ? "time" : "times"}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
    </>
  );
}
