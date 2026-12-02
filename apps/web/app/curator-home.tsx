"use client";

import Link from "next/link";
import { useState } from "react";
import type { AllergenView } from "@healtheat/shared";
import { RematchControl } from "./curate/rematch";
import {
  TIER_LABELS,
  allergenHref,
  getCuratorProfile,
  listAllergens,
  unmatchedQueue,
} from "./lib/curate";
import { formatDay } from "./lib/home";
import { LoadError, useLoad } from "./use-load";
import styles from "./manage.module.css";
import stack from "./stack.module.css";

// Curator Home (T21; design doc, Pages table, Home row, and the Home wireframe's second screen), laid
// out as the v2 UI design's "Curator Home" artboard (T40): h1 "Dictionary", then the dictionary's
// health (counts, any re-match left unfinished, the allergen table), the unmatched queue, recent
// edits and the Curator's own work. A Curator sees dictionary data and aggregate counts only, never a
// member's log.

/** The first few phrases of a list, for a table cell. */
function preview(phrases: string[], n = 4): string {
  if (phrases.length === 0) return "none";
  return phrases.length <= n
    ? phrases.join(", ")
    : `${phrases.slice(0, n).join(", ")}, +${phrases.length - n} more`;
}

export function CuratorHome() {
  const [dictionary, retry] = useLoad(listAllergens);
  return (
    <div className={styles.view} data-testid="curator-home">
      <h1>Dictionary</h1>
      <p className="lede">
        The allergen dictionary that every cached USDA food is matched against. Saving an edit
        re-matches the cached foods in the same request.
      </p>
      {dictionary.kind === "loading" ? (
        <p className={styles.status} role="status">
          Loading the dictionary…
        </p>
      ) : dictionary.kind === "error" ? (
        <LoadError failure={dictionary.failure} retry={retry} testId="dictionary-error" />
      ) : (
        <Health allergens={dictionary.data.allergens} />
      )}
      <Unmatched />
      {dictionary.kind === "done" ? <RecentEdits allergens={dictionary.data.allergens} /> : null}
      <YourWork />
    </div>
  );
}

function Health({ allergens }: { allergens: AllergenView[] }) {
  const synonyms = allergens.reduce((n, a) => n + a.synonyms.length, 0);
  return (
    <section aria-labelledby="health-heading" data-testid="curator-dictionary">
      <h2 id="health-heading">Health</h2>
      <ul className={styles.tiles}>
        <li className={styles.tile} data-testid="count-allergens">
          <span>Allergens</span> <strong>{allergens.length}</strong>
        </li>
        <li className={styles.tile} data-testid="count-synonyms">
          <span>Synonyms</span> <strong>{synonyms}</strong>
        </li>
      </ul>
      <Rematches allergens={allergens} />
      <h3 id="allergens-heading">Allergens</h3>
      <p className={styles.sub}>
        Ingredient text from USDA branded foods is matched against these synonyms; foods without
        ingredient text, and every food for sensitivities, are matched on description keywords.
      </p>
      {allergens.length === 0 ? (
        <p className={styles.muted}>The dictionary is empty.</p>
      ) : (
        <AllergenTable allergens={allergens} />
      )}
      <div className={styles.actions}>
        <Link href="/curate/allergens" className="button-link">
          Open the allergen list
        </Link>
        <Link href="/curate/allergens/new">Add allergen</Link>
      </div>
      <p className={styles.note}>
        Curators see dictionary data and aggregate match counts only, never a member’s log. Edits
        are attributed to you and counted on your Curator profile.
      </p>
    </section>
  );
}

/**
 * "Re-match left unfinished": one line per entry whose re-match stopped before every cached food was
 * matched, each with its own Continue. The lines are the entries unfinished when the page loaded, so a
 * finished one stays and says "Re-match done". One Continue runs at a time (a re-match holds the
 * function for up to 60 seconds); the others wait and say for which.
 */
function Rematches({ allergens }: { allergens: AllergenView[] }) {
  const [unfinished] = useState(() => allergens.filter((a) => a.rematchPending));
  const [finished, setFinished] = useState<ReadonlySet<string>>(() => new Set());
  const [running, setRunning] = useState<AllergenView | null>(null);
  const left = unfinished.filter((a) => !finished.has(a.id)).length;
  return (
    <div data-testid="curator-rematches">
      <h3 id="rematch-heading">Re-match left unfinished</h3>
      {unfinished.length > 0 ? (
        <ul className={styles.rematchList} aria-labelledby="rematch-heading">
          {unfinished.map((a) => (
            <li key={a.id} data-testid="rematch-row">
              <strong>{a.displayName}:</strong>{" "}
              <RematchControl
                id={a.id}
                name={a.displayName}
                blocked={running !== null && running.id !== a.id}
                onPending={(pending) =>
                  setRunning((r) => (pending ? a : r?.id === a.id ? null : r))
                }
                onDone={() => setFinished((f) => new Set(f).add(a.id))}
              />
              {running !== null && running.id !== a.id && !finished.has(a.id) ? (
                <span className={styles.waits} data-testid="rematch-waits">
                  Waits until the {running.displayName} re-match finishes.
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p data-testid="rematch-summary">
        {left === 0
          ? "Every cached food is matched against the current dictionary."
          : `${left} re-match${left === 1 ? " is" : "es are"} unfinished. Continue ${left === 1 ? "it" : "them"} above.`}
      </p>
    </div>
  );
}

function AllergenTable({ allergens }: { allergens: AllergenView[] }) {
  return (
    <div className={styles.tableWrap}>
      {/* Explicit roles: the stacked phone layout changes the table's display, and some browsers
          then drop its table semantics (stack.module.css). */}
      <table
        className={`${styles.table} ${stack.stack}`}
        role="table"
        aria-labelledby="allergens-heading"
      >
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              Allergen
            </th>
            <th scope="col" role="columnheader">
              Tier
            </th>
            <th scope="col" role="columnheader" className={styles.num}>
              Synonyms
            </th>
            <th scope="col" role="columnheader">
              Ingredient text
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {allergens.map((a) => (
            <tr role="row" key={a.id} data-testid="dictionary-row">
              <th scope="row" role="rowheader" data-label="Allergen">
                <Link href={allergenHref(a.key)}>{a.displayName}</Link>
                {a.source === "curator" ? (
                  <>
                    {" "}
                    <span className={styles.chip} title="Changed by a Curator since the seed">
                      edited
                    </span>
                  </>
                ) : null}
              </th>
              <td role="cell" data-label="Tier">
                {TIER_LABELS[a.tier]}
              </td>
              <td role="cell" data-label="Synonyms" className={styles.num}>
                {a.synonyms.length}
              </td>
              <td role="cell" data-label="Ingredient text" className={styles.phrasesCell}>
                {/* On the span, not the cell: the stacked label must not take its fade. */}
                <span className={styles.phrases}>{preview(a.synonyms)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The unmatched queue's size and the way into it, loaded on its own. */
function Unmatched() {
  const [queue, retry] = useLoad(unmatchedQueue);
  return (
    <section aria-labelledby="unmatched-heading" data-testid="curator-unmatched">
      <h2 id="unmatched-heading">Unmatched ingredients</h2>
      {queue.kind === "done" ? (
        <p data-testid="unmatched-count">
          {queue.data.total === 0
            ? "No ingredient phrases wait for review."
            : `${queue.data.total} ingredient phrase${queue.data.total === 1 ? " matched no synonym and waits" : "s matched no synonym and wait"} for review.`}
        </p>
      ) : queue.kind === "error" ? (
        <LoadError failure={queue.failure} retry={retry} testId="unmatched-error" />
      ) : (
        <p role="status">Loading…</p>
      )}
      <div className={styles.actions}>
        <Link href="/curate/unmatched" className="button-link" data-testid="unmatched-link">
          Review unmatched ingredients
        </Link>
      </div>
    </section>
  );
}

/** Entries a Curator changed since the seed: the dictionary's own record of recent edits. */
function RecentEdits({ allergens }: { allergens: AllergenView[] }) {
  const edited = allergens.filter((a) => a.source === "curator");
  return (
    <section aria-labelledby="edits-heading" data-testid="curator-edits">
      <h2 id="edits-heading">Edited by Curators</h2>
      {edited.length === 0 ? (
        <p className={styles.muted}>Every entry is still as the seed wrote it.</p>
      ) : (
        <ul>
          {edited.map((a) => (
            <li key={a.id}>
              <Link href={allergenHref(a.key)}>{a.displayName}</Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Curator's own counters (CuratorProfile `editsCount`, `lastEditAt`; design doc, Data model). */
function YourWork() {
  const [profile, retry] = useLoad(getCuratorProfile);
  return (
    <section aria-labelledby="activity-heading" data-testid="curator-activity">
      <h2 id="activity-heading">Your work</h2>
      {profile.kind === "done" ? (
        <p data-testid="your-edits">
          {profile.data.editsCount} dictionary edit{profile.data.editsCount === 1 ? "" : "s"} by you
          {profile.data.lastEditAt ? `, the last on ${formatDay(profile.data.lastEditAt)}` : ""}.
        </p>
      ) : profile.kind === "error" ? (
        <LoadError failure={profile.failure} retry={retry} testId="edits-error" />
      ) : (
        <p role="status">Loading…</p>
      )}
    </section>
  );
}
