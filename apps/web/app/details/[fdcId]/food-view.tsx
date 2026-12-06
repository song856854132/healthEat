"use client";

import Link from "next/link";
import { Fragment, useEffect, useRef, useState } from "react";
import { FOOD_CATEGORY_ESTIMATE_LABEL } from "@healtheat/shared";
import type {
  AllergenAlert,
  FoodAllergenMatch,
  FoodDetails,
  FoodDetailsResponse,
  LocalStats,
  MeResponse,
  ServingSize,
} from "@healtheat/shared";
import { useAuth } from "../../auth-context";
import { CachedNote } from "../../cached-note";
import { getFood } from "../../lib/foods";
import type { Failure } from "../../lib/foods";
import { formatAmount, headlineFirst, scaled } from "../../lib/nutrients";
import { profileHref } from "../../lib/profiles";
import { getMyAllergens } from "../../lib/settings";
import styles from "../../foods.module.css";
import { LogForm } from "./log-form";

type State =
  | { kind: "loading" }
  | { kind: "error"; failure: Failure }
  | { kind: "done"; food: FoodDetailsResponse };

const PER_100G: ServingSize = { label: "100 g", grams: 100 };

export function FoodView({ fdcId, date }: { fdcId: number; date?: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const { me } = useAuth();
  const viewer = me?.user.username ?? null;
  const member = me ? actsAsMember(me) : false;
  // Read with the food, not after it: the warning above Log must not wait for USDA.
  const avoid = useAvoidList(member ? viewer : null);
  // The quiet re-read of the stats after a log: a newer log aborts the older read, so the last
  // answer shown is always the newest one.
  const statsRead = useRef<AbortController | null>(null);
  useEffect(() => () => statsRead.current?.abort(), []);
  function rereadStats() {
    statsRead.current?.abort();
    const controller = new AbortController();
    statsRead.current = controller;
    getFood(fdcId, controller.signal).then(
      (r) => {
        if (!r.ok || controller.signal.aborted) return;
        setState((s) =>
          s.kind === "done" && s.food.fdcId === r.data.fdcId
            ? { kind: "done", food: { ...s.food, localStats: r.data.localStats } }
            : s,
        );
      },
      () => undefined,
    );
  }
  // Another account (or none) in this tab since the stats were read, after a sign-in or sign-out in
  // another tab: the grams were the earlier account's, so drop them and read again. Runs on a change
  // of account only.
  const statsFor = useRef(viewer);
  useEffect(() => {
    const before = statsFor.current;
    statsFor.current = viewer;
    if (before === null || before === viewer) return;
    setState((s) =>
      s.kind === "done"
        ? {
            kind: "done",
            food: { ...s.food, localStats: { ...s.food.localStats, myGrams7d: null } },
          }
        : s,
    );
    rereadStats();
  }, [viewer]);

  useEffect(() => {
    const controller = new AbortController();
    getFood(fdcId, controller.signal).then(
      (r) =>
        setState(r.ok ? { kind: "done", food: r.data } : { kind: "error", failure: r.failure }),
      () => undefined, // aborted: the page moved on
    );
    return () => controller.abort();
  }, [fdcId, attempt]);

  useEffect(() => {
    if (state.kind === "done") document.title = `${state.food.description} · healthEat`;
  }, [state]);

  if (state.kind === "loading") {
    return (
      <p className={styles.status} role="status">
        Loading food {fdcId}…
      </p>
    );
  }
  if (state.kind === "error") {
    const missing = state.failure.error === "food_not_found";
    return (
      <div className={styles.error} role="alert" data-testid="food-error">
        <h1>{missing ? "Food not found" : "Could not load this food"}</h1>
        <p>{state.failure.message}</p>
        {missing ? (
          <p>
            <Link href="/search">Search foods</Link>
          </p>
        ) : (
          <button
            type="button"
            onClick={() => {
              setState({ kind: "loading" });
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  return (
    <FoodDetailsView
      food={state.food}
      date={date}
      member={member}
      viewer={viewer}
      avoid={avoid}
      // The week's counts and the member's own grams changed: read them again, quietly. A failure
      // keeps the numbers from when the page opened.
      onLogged={rereadStats}
    />
  );
}

/** Member Home's rule (home-view.tsx): an account acting as Curator or Admin is not a member here. */
function actsAsMember(me: MeResponse): boolean {
  const { activeRole, roles } = me.user;
  if (activeRole !== "member" && roles.includes(activeRole)) return false;
  return roles.includes("member");
}

/**
 * The member's avoid list. A failed read is said, never shown as "nothing avoided": the warning above
 * Log is the page's safety promise. Read again when the member comes back to the tab, since they may
 * have changed it on /profile meanwhile.
 */
type AvoidList =
  | { kind: "none" } // not acting as a member
  | { kind: "loading" }
  | { kind: "failed"; retry: () => void }
  | { kind: "done"; keys: ReadonlySet<string> };

function useAvoidList(username: string | null): AvoidList {
  const [loaded, setLoaded] = useState<{
    username: string;
    keys: ReadonlySet<string> | null;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!username) return;
    const again = () => {
      if (document.visibilityState === "visible") setAttempt((n) => n + 1);
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [username]);
  useEffect(() => {
    if (!username) return;
    const controller = new AbortController();
    getMyAllergens(controller.signal).then(
      (r) =>
        setLoaded({
          username,
          keys: r.ok
            ? new Set(r.data.allergens.filter((a) => a.mode === "avoid").map((a) => a.key))
            : null,
        }),
      () => undefined, // aborted: the account or the page changed
    );
    return () => controller.abort();
  }, [username, attempt]);
  if (!username) return { kind: "none" };
  if (!loaded || loaded.username !== username) return { kind: "loading" };
  if (!loaded.keys) return { kind: "failed", retry: () => setAttempt((n) => n + 1) };
  return { kind: "done", keys: loaded.keys };
}

/** "Milk, Lactose (food-category estimate)": how sure a match is, said in words. */
function allergenNames(matches: readonly AllergenAlert[]): string {
  return matches
    .map((a) =>
      a.matchKind === "description"
        ? `${a.displayName} (${FOOD_CATEGORY_ESTIMATE_LABEL})`
        : a.displayName,
    )
    .join(", ");
}

function FoodDetailsView({
  food,
  date,
  member,
  viewer,
  avoid,
  onLogged,
}: {
  food: FoodDetailsResponse;
  date?: string;
  member: boolean;
  viewer: string | null;
  avoid: AvoidList;
  onLogged: () => void;
}) {
  const avoided = avoid.kind === "done" ? food.allergens.filter((a) => avoid.keys.has(a.key)) : [];
  // What the last log call said (null until one succeeds): it replaces the warning read from the
  // member's settings, since the API matched at the moment of logging. It stands only for the account
  // and the avoid list it was made under: another account, or a changed list, shows the settings again.
  const context = `${viewer ?? ""}|${avoid.kind === "done" ? [...avoid.keys].sort().join(",") : avoid.kind}`;
  const [logged, setLogged] = useState<{ alerts: AllergenAlert[]; under: string } | null>(null);
  const lastLog = logged && logged.under === context ? logged : null;
  const portions = [PER_100G, ...food.servingSizes.filter((s) => s.label !== PER_100G.label)];
  // The label serving of a branded food is the usual portion; otherwise start from 100 g.
  const [portion, setPortion] = useState<ServingSize>(food.servingSizes[0] ?? PER_100G);
  const [custom, setCustom] = useState("");
  const customGrams = Number(custom);
  // 0 while "Other amount" has no usable number yet: the table shows per 100 g only, and the log
  // form asks for an amount.
  const grams =
    portion.label !== CUSTOM
      ? portion.grams
      : Number.isFinite(customGrams) && customGrams > 0
        ? customGrams
        : 0;

  const warning = lastLog ? lastLog.alerts : avoided;
  const logSection = (
    <section key="log" aria-labelledby="portion-heading">
      <h2 id="portion-heading">Log this food</h2>
      {member && !lastLog && avoid.kind === "loading" ? (
        <p className="hint" role="status" data-testid="avoid-checking">
          Checking your allergen settings…
        </p>
      ) : null}
      {member && !lastLog && avoid.kind === "failed" ? (
        <div className={styles.alert} role="alert" data-testid="avoid-unknown">
          Could not check your allergen settings, so this page cannot warn you before Log. Check
          &ldquo;Allergens detected&rdquo; below first.{" "}
          <button type="button" onClick={avoid.retry}>
            Check again
          </button>
        </div>
      ) : null}
      {warning.length > 0 ? (
        // v2 UI design, artboard "4. Food details": the avoided-allergen line sits at the top of the
        // form, before "Log", and describes the Log button. After a log it is the hard alert (design
        // doc: an avoid-mode allergen the moment it is logged), announced; each attempt clears the
        // last one first, so a repeat log mounts and announces it again.
        <div
          key={lastLog ? "alert" : "warning"}
          id="avoid-warning"
          className={styles.alert}
          role={lastLog ? "alert" : undefined}
          data-testid={lastLog ? "log-alert" : "avoid-warning"}
        >
          <strong>Contains {allergenNames(warning)}</strong>, which you avoid.
        </div>
      ) : null}
      <div className={styles.portionRow}>
        <label htmlFor="portion">Portion</label>
        <select
          id="portion"
          value={portion.label}
          onChange={(e) => {
            const label = e.target.value;
            setPortion(
              label === CUSTOM
                ? { label: CUSTOM, grams: 0 }
                : (portions.find((p) => p.label === label) ?? PER_100G),
            );
          }}
        >
          {portions.map((p) => (
            <option key={p.label} value={p.label}>
              {p.label}
            </option>
          ))}
          <option value={CUSTOM}>Other amount…</option>
        </select>
        {portion.label === CUSTOM ? (
          <>
            <label htmlFor="portion-grams" className={styles.srOnly}>
              Grams
            </label>
            <input
              id="portion-grams"
              type="number"
              inputMode="decimal"
              min="0.1"
              step="any"
              placeholder="grams"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              className={styles.gramsInput}
            />
            <span>g</span>
          </>
        ) : null}
      </div>
      <LogForm
        fdcId={food.fdcId}
        grams={grams}
        date={date}
        describedBy={warning.length > 0 ? "avoid-warning" : undefined}
        // A new attempt drops the last log's alert: until it answers, the warning from the
        // member's settings shows, so a failed log never sits beside an earlier log's alert.
        onAttempt={() => setLogged(null)}
        onLogged={(alerts) => {
          setLogged({ alerts, under: context });
          onLogged();
        }}
      />
    </section>
  );
  const allergensSection = (
    <section key="allergens" aria-labelledby="allergens-heading">
      <h2 id="allergens-heading">Allergens detected</h2>
      <Allergens matches={food.allergens} />
    </section>
  );
  const nutrientsSection = (
    <section key="nutrients" aria-labelledby="nutrients-heading">
      <h2 id="nutrients-heading">Nutrients</h2>
      <Nutrients food={food} grams={grams} />
    </section>
  );

  return (
    <article className={styles.food}>
      <p className={styles.crumb}>
        <Link href="/search">← Search foods</Link>
      </p>
      <h1 data-testid="food-title">{food.description}</h1>
      <p className={styles.meta}>
        {[food.brandOwner, food.dataType, `FDC ${food.fdcId}`].filter(Boolean).join(" · ")}
      </p>
      {food.cached ? <CachedNote fetchedAt={food.fetchedAt} /> : null}

      {/* v2 UI design, change list: for a member the log form comes first. One keyed list, so a
          change of `member` (the session check landing, a role switch, a 401 on Log) moves the
          sections without remounting the log form and losing its meal or its answer. */}
      {member
        ? [logSection, nutrientsSection, allergensSection]
        : [allergensSection, logSection, nutrientsSection]}

      {food.ingredientsText ? (
        <section aria-labelledby="ingredients-heading">
          <h2 id="ingredients-heading">Ingredients</h2>
          <p data-testid="ingredients">{food.ingredientsText}</p>
        </section>
      ) : null}

      <OnHealthEat stats={food.localStats} member={member} />

      <p className={styles.source}>
        Source: USDA FoodData Central, FDC ID {food.fdcId}. Allergens are detected by healthEat from
        the ingredient list and the food&apos;s name; check the package label before relying on
        them.
      </p>
    </article>
  );
}

const CUSTOM = "__custom__";

function times(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/**
 * "On healthEat" (v2 UI design, artboard "4. Food details"; T28's `localStats`): this week's logs
 * by everyone, the opted-in members who logged it, and the member's own 7-day grams. The API fills
 * the grams for any signed-in caller (every account holds the member role and can log), but an
 * account acting as Curator or Admin keeps the visitor's Details (T36), so they show in the member
 * view only.
 */
function OnHealthEat({ stats, member }: { stats: LocalStats; member: boolean }) {
  const { logCount7d, memberCount7d, publicLoggers, myGrams7d } = stats;
  return (
    <section aria-labelledby="local-heading" data-testid="local-stats">
      <h2 id="local-heading">On healthEat</h2>
      <p data-testid="local-week">
        {logCount7d === 0
          ? "Nobody has logged this food in the last 7 days."
          : `Logged ${times(logCount7d, "time", "times")} in the last 7 days by ${times(memberCount7d, "member", "members")}.`}
      </p>
      {publicLoggers && publicLoggers.length > 0 ? (
        <p data-testid="local-loggers">
          Members who share their logs:{" "}
          {publicLoggers.map((u, i) => (
            <Fragment key={u}>
              {i > 0 ? ", " : ""}
              <Link href={profileHref(u)}>{u}</Link>
            </Fragment>
          ))}
          .
        </p>
      ) : null}
      {member && myGrams7d !== null ? (
        <p data-testid="local-mine">
          {myGrams7d > 0
            ? `Your last 7 days: ${formatAmount(myGrams7d)} g in all.`
            : "You have not logged it in your last 7 days."}
        </p>
      ) : null}
    </section>
  );
}

const TIER_LABELS: Record<FoodAllergenMatch["tier"], string> = {
  allergy: "allergy",
  sensitivity: "sensitivity",
  both: "allergy and sensitivity",
};

function Allergens({ matches }: { matches: readonly FoodAllergenMatch[] }) {
  if (matches.length === 0) {
    return (
      <p data-testid="allergens-none">
        None of the allergens in the healthEat dictionary were found in this food.
      </p>
    );
  }
  return (
    <ul className={styles.chips} data-testid="allergens">
      {matches.map((m) => (
        <li key={m.key} className={styles.chip} data-tier={m.tier}>
          <span className={styles.chipName}>{m.displayName}</span>
          <span className={styles.chipTier}>{TIER_LABELS[m.tier]}</span>
          {m.matchKind === "description" ? (
            <span className={styles.chipEstimate}>{FOOD_CATEGORY_ESTIMATE_LABEL}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Nutrients({ food, grams }: { food: FoodDetails; grams: number }) {
  if (food.nutrients.length === 0) return <p>USDA lists no nutrient values for this food.</p>;
  const showPortion = grams > 0 && grams !== 100;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.nutrients} data-testid="nutrients">
        <thead>
          <tr>
            <th scope="col">Nutrient</th>
            <th scope="col">Per 100 g</th>
            {showPortion ? <th scope="col">Per {formatAmount(grams)} g</th> : null}
          </tr>
        </thead>
        <tbody>
          {headlineFirst(food.nutrients).map((n) => (
            <tr key={`${n.nutrientId}-${n.unit}`}>
              <th scope="row">{n.name}</th>
              <td>
                {formatAmount(n.amountPer100g)} {n.unit}
              </td>
              {showPortion ? (
                <td>
                  {formatAmount(scaled(n.amountPer100g, grams))} {n.unit}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
