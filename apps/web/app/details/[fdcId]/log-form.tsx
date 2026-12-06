"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { LogEntryCreateInput, MAX_LOG_GRAMS, MEALS } from "@healtheat/shared";
import type { AllergenAlert, LogEntryView, Meal } from "@healtheat/shared";
import { useAuth } from "../../auth-context";
import { logFood } from "../../lib/foods";
import { MEAL_LABELS, formatLogDate, mealForHour, newRequestId } from "../../lib/logs";
import { formatAmount } from "../../lib/nutrients";
import styles from "../../foods.module.css";

/** The smallest amount the form logs (matches the custom amount input's min). */
const MIN_GRAMS = 0.1;

type Outcome =
  | { kind: "logged"; entry: LogEntryView }
  | { kind: "signedOut" }
  | { kind: "error"; message: string };

/**
 * "Log this" on Details (design doc, Pages table: member column "log and portion"). Anyone sees the
 * form; identity is asked for only on submit (design doc: "Identity is requested only at the moment
 * it is needed"), so a signed-out visitor gets a log-in prompt instead of a hidden button. Logs to
 * today in the member's time zone (the API's default), or to `date` when the visit started from that
 * day's log (backfill; a date after today is refused by the API with date_in_future). The alerts a log
 * returns go to `onLogged`: Details shows them at the top of its "Log this food" section. `onAttempt`
 * marks the start of each attempt, refused here or sent. `describedBy` names the warning above the
 * form, so the Log button reads it out.
 */
export function LogForm({
  fdcId,
  grams,
  date,
  describedBy,
  onAttempt,
  onLogged,
}: {
  fdcId: number;
  grams: number;
  date?: string;
  describedBy?: string;
  onAttempt: () => void;
  onLogged: (alerts: AllergenAlert[]) => void;
}) {
  const [meal, setMeal] = useState<Meal>(() => mealForHour(new Date().getHours()));
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  // What the last attempt said, for the account that made it: after a sign-in as someone else in
  // another tab it is not shown (a sign-out keeps it, so the log-in prompt stays).
  const { me } = useAuth();
  const viewer = me?.user.username ?? null;
  const [said, setSaid] = useState<{ outcome: Outcome; by: string | null } | null>(null);
  const outcome = said && (viewer === null || said.by === viewer) ? said.outcome : null;
  const setOutcome = (o: Outcome | null) => setSaid(o ? { outcome: o, by: viewer } : null);
  // One id per log (#51): a tap repeated after a lost answer sends the same id, so the API writes the
  // entry once. A new id after a success, a conflict, or any change to what is being logged.
  const requestId = useRef<string | undefined>(undefined);
  useEffect(() => {
    requestId.current = undefined;
  }, [fdcId, grams, meal, date]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return;
    onAttempt();
    if (!(grams >= MIN_GRAMS)) {
      setOutcome({
        kind: "error",
        message: grams > 0 ? `Enter at least ${MIN_GRAMS} g.` : "Enter an amount in grams.",
      });
      return;
    }
    requestId.current ??= newRequestId();
    const parsed = LogEntryCreateInput.safeParse({
      fdcId,
      grams,
      meal,
      ...(date ? { date } : {}),
      ...(requestId.current ? { requestId: requestId.current } : {}),
    });
    if (!parsed.success) {
      setOutcome({
        kind: "error",
        message:
          grams > MAX_LOG_GRAMS
            ? `One entry can be at most ${MAX_LOG_GRAMS.toLocaleString("en-US")} g.`
            : "That amount cannot be logged.",
      });
      return;
    }
    busy.current = true;
    setPending(true);
    setOutcome(null);
    const result = await logFood(parsed.data);
    busy.current = false;
    setPending(false);
    if (result.ok || result.failure.error === "request_id_conflict") requestId.current = undefined;
    if (result.ok) {
      setOutcome({ kind: "logged", entry: result.data.entry });
      onLogged(result.data.alerts);
    } else if (result.failure.status === 401) {
      setOutcome({ kind: "signedOut" });
    } else {
      setOutcome({ kind: "error", message: result.failure.message });
    }
  }

  return (
    <form id="log" className={styles.logForm} onSubmit={onSubmit} noValidate>
      {date ? (
        <p className={styles.logDateNote} data-testid="log-date">
          Logs to <strong>{formatLogDate(date)}</strong>
        </p>
      ) : null}
      <label htmlFor="log-meal">Meal</label>
      <select id="log-meal" value={meal} onChange={(e) => setMeal(e.target.value as Meal)}>
        {MEALS.map((m) => (
          <option key={m} value={m}>
            {MEAL_LABELS[m]}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className={styles.primary}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-describedby={describedBy}
      >
        {pending ? "Logging…" : grams > 0 ? `Log ${formatAmount(grams)} g` : "Log this"}
      </button>
      <div aria-live="polite" className={styles.logOutcome}>
        {outcome ? <OutcomeView outcome={outcome} /> : null}
      </div>
    </form>
  );
}

function OutcomeView({ outcome }: { outcome: Outcome }) {
  if (outcome.kind === "signedOut") {
    return (
      <p data-testid="log-signed-out">
        <Link href="/login">Log in</Link> or <Link href="/register">create an account</Link> to log
        this food.
      </p>
    );
  }
  if (outcome.kind === "error") {
    return (
      <p className={styles.errorText} data-testid="log-error">
        {outcome.message}
      </p>
    );
  }
  const { entry } = outcome;
  return (
    <p data-testid="log-done">
      Logged {formatAmount(entry.grams)} g to {MEAL_LABELS[entry.meal].toLowerCase()} on{" "}
      {entry.date}. <Link href={`/log/${entry.date}`}>See the day log</Link>
    </p>
  );
}
