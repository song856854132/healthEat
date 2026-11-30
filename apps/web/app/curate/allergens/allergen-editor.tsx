"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { ALLERGEN_TIERS, AllergenCreateInput, AllergenUpdateInput } from "@healtheat/shared";
import type { AllergenTier, AllergenView, RematchProgress } from "@healtheat/shared";
import { RoleGate } from "../../role-gate";
import { Field } from "../../field";
import {
  TIER_LABELS,
  allergenHref,
  createAllergen,
  deleteAllergen,
  deleteRefusal,
  listAllergens,
  parsePhrases,
  updateAllergen,
} from "../../lib/curate";
import { fieldErrors } from "../../lib/request";
import { LoadError, useLoad } from "../../use-load";
import { RematchControl } from "../rematch";
import styles from "../../manage.module.css";
import editor from "./allergen-editor.module.css";

// /curate/allergens/new and /curate/allergens/[key] (design doc, Pages table: per-allergen synonyms and
// description keywords, re-match status and "Continue re-match"). A save sends every field (PUT replaces
// them) and the API re-matches the cached foods in the same request: 200/201 when done, 202 when the
// 60-second budget ran out and "Continue re-match" finishes it.
//
// Laid out as the v2 UI design's "Allergen editor" artboard (T42; a reference, not a spec, per the
// owner): one section per part of the entry, each phrase list as removable chips with its own Add box,
// the tier as a choice with what each one means, and the re-match status in its own section above Save.
// The design's description field and per-allergen match kind are not in the data model, so the app's
// fields stay (its change list, "Check before porting").

/** What each tier does, beside its choice. */
const TIER_HINTS: Record<AllergenTier, string> = {
  allergy: "Any trace is a hard alert.",
  sensitivity: "Hits add up in the weekly exposure meter.",
  both: "Each member chooses: a hard alert, or the exposure meter.",
};

/** The static /curate/allergens/new route shadows an entry keyed "new", so that key is refused here. */
const RESERVED_KEYS = new Set(["new"]);

const LIST_FIELDS = ["synonyms", "descriptionKeywords", "excludePhrases"] as const;

/**
 * The matcher splits a label's ingredients at these (apps/api/src/services/dictionary.ts,
 * ingredientSegments), so a synonym or exclude phrase holding one can never match a single ingredient.
 * Commas already separate phrases here. Description keywords are matched against the whole food name,
 * which is not split, so they may keep punctuation.
 */
const SPLIT_PUNCTUATION = /[;:.()[\]{}]/;
const SPLIT_FIELDS = ["synonyms", "excludePhrases"] as const;

const STALE =
  "This entry changed since you opened it (another Curator saved it). Nothing was saved; the form now shows it as stored. Make your change again.";

/** The fields a save replaces, compared with the stored entry before writing over it. */
const sameEntry = (a: AllergenView, b: AllergenView) =>
  JSON.stringify([a.displayName, a.tier, a.synonyms, a.descriptionKeywords, a.excludePhrases]) ===
  JSON.stringify([b.displayName, b.tier, b.synonyms, b.descriptionKeywords, b.excludePhrases]);
type ListField = (typeof LIST_FIELDS)[number];

type Values = {
  key: string;
  displayName: string;
  tier: AllergenTier;
  synonyms: string[];
  descriptionKeywords: string[];
  excludePhrases: string[];
};
type Errors = Partial<Record<keyof Values | "form", string>>;
/** What each list's Add box holds and has not been added yet. */
type Drafts = Record<ListField, string>;

const NO_DRAFTS: Drafts = { synonyms: "", descriptionKeywords: "", excludePhrases: "" };

const toValues = (a?: AllergenView): Values => ({
  key: a?.key ?? "",
  displayName: a?.displayName ?? "",
  tier: a?.tier ?? "allergy",
  synonyms: [...(a?.synonyms ?? [])],
  descriptionKeywords: [...(a?.descriptionKeywords ?? [])],
  excludePhrases: [...(a?.excludePhrases ?? [])],
});

const MAX_PHRASES = 200;
const MAX_PHRASE_LENGTH = 80;
/** Chips shown before "Show all". */
const COLLAPSED = 8;

/** Why one phrase cannot go into `field`, or null when it can. */
function phraseProblem(field: ListField, phrase: string): string | null {
  if (phrase.length > MAX_PHRASE_LENGTH) return "Each phrase is at most 80 characters.";
  if ((SPLIT_FIELDS as readonly string[]).includes(field) && SPLIT_PUNCTUATION.test(phrase))
    return `“${phrase}” has punctuation that ingredient labels are split at (; : . or brackets), so it cannot match inside one ingredient. Write the words without it.`;
  return null;
}

/** The phrases of `text` that `list` does not hold yet (compared without case), in order. */
function newPhrases(list: readonly string[], text: string): string[] {
  const held = new Set(list.map((p) => p.toLowerCase()));
  return parsePhrases(text).filter((p) => !held.has(p.toLowerCase()));
}

/** zod's wording for a list field's issue, said in terms of the phrases the Curator typed. */
function listMessage(path: readonly PropertyKey[], code: string, message: string): string {
  if (path.length > 1)
    return code === "too_big" ? "Each phrase is at most 80 characters." : message;
  return code === "too_big" ? "At most 200 phrases." : message;
}

// ---- new -----------------------------------------------------------------------------------------

export function NewAllergen() {
  return (
    <RoleGate role="curator" title="Add allergen">
      {() => (
        <main className={styles.view}>
          <p>
            <Link href="/curate/allergens">← Allergen dictionary</Link>
          </p>
          <h1>Add allergen</h1>
          <AllergenForm />
        </main>
      )}
    </RoleGate>
  );
}

// ---- edit ----------------------------------------------------------------------------------------

export function EditAllergen({ allergenKey, added }: { allergenKey: string; added: boolean }) {
  return (
    <RoleGate role="curator" title="Edit allergen">
      {() => <Editor allergenKey={allergenKey} added={added} />}
    </RoleGate>
  );
}

function Editor({ allergenKey, added }: { allergenKey: string; added: boolean }) {
  const router = useRouter();
  const [dictionary, retry] = useLoad(listAllergens);
  // "Added to the dictionary" shows once: the ?added=1 the create form sent is dropped from the URL, so
  // a reload or a shared link does not say it again.
  const [justAdded] = useState(added);
  useEffect(() => {
    if (added) router.replace(allergenHref(allergenKey));
  }, [added, allergenKey, router]);
  const [deleted, setDeleted] = useState<string | null>(null);
  // The entry as the last save (or finished re-match) left it; the loaded copy until then. Kept here
  // rather than refetched, so finishing a re-match never resets a form with unsaved edits.
  const [current, setCurrent] = useState<AllergenView | null>(null);
  // The progress the last save answered, for "N foods left"; `run` restarts the control on each save, and
  // `finished` keeps it on screen saying "Re-match done" once a Continue finished it.
  const [rematch, setRematch] = useState<{
    run: number;
    progress?: RematchProgress;
    finished?: boolean;
  }>({ run: 0 });
  // A Continue still running when a save restarted the control must not report into the newer run.
  const runRef = useRef(0);
  const allergen =
    current ??
    (dictionary.kind === "done"
      ? dictionary.data.allergens.find((a) => a.key === allergenKey)
      : undefined);

  const run = rematch.run;

  if (deleted)
    return (
      <main className={styles.view}>
        <h1>Allergen deleted</h1>
        <p role="status" data-testid="allergen-deleted">
          {deleted} is no longer in the dictionary, and its matches were removed from every food.
        </p>
        <p>
          <Link href="/curate/allergens">Back to the dictionary</Link>
        </p>
      </main>
    );

  return (
    <main className={styles.view}>
      <p>
        <Link href="/curate/allergens">← Allergen dictionary</Link>
      </p>
      <h1>{allergen ? allergen.displayName : "Edit allergen"}</h1>
      {dictionary.kind === "loading" ? (
        <p className={styles.status} role="status">
          Loading…
        </p>
      ) : dictionary.kind === "error" ? (
        <LoadError failure={dictionary.failure} retry={retry} testId="allergen-error" />
      ) : !allergen ? (
        <p data-testid="allergen-missing">
          There is no allergen with the key <code>{allergenKey}</code>; it may have been deleted.{" "}
          <Link href="/curate/allergens">Back to the dictionary</Link>
        </p>
      ) : (
        <>
          {justAdded ? (
            <p role="status" className="hint" data-testid="allergen-added">
              Added to the dictionary.
            </p>
          ) : null}
          <p className={styles.sub}>
            Key <code>{allergen.key}</code> (its address; it never changes) ·{" "}
            {allergen.source === "curator" ? "edited by a Curator" : "as seeded"}
          </p>
          <AllergenForm
            key={allergen.id}
            allergen={allergen}
            rematchPending={allergen.rematchPending}
            rematch={
              <section
                aria-labelledby="rematch-heading"
                className={editor.section}
                data-testid="allergen-rematch-section"
              >
                <h2 id="rematch-heading">Re-match</h2>
                {allergen.rematchPending || rematch.finished ? (
                  <p className={styles.progress} data-testid="allergen-rematch">
                    <RematchControl
                      key={rematch.run}
                      id={allergen.id}
                      name={allergen.displayName}
                      initial={rematch.progress}
                      onDone={() => {
                        if (run !== runRef.current) return;
                        setCurrent((c) => ({ ...(c ?? allergen), rematchPending: false }));
                        setRematch((r) => ({ ...r, finished: true }));
                      }}
                    />
                  </p>
                ) : (
                  <p className={editor.hint} data-testid="allergen-matched">
                    Every cached food is matched against this entry as stored.
                  </p>
                )}
              </section>
            }
            onSaved={(written, progress) => {
              runRef.current += 1;
              setCurrent(written);
              setRematch({ run: runRef.current, progress });
            }}
            onStale={(stored) => {
              // The stored copy decides the re-match status now: restart the control without the
              // progress an earlier save of this page answered.
              runRef.current += 1;
              setCurrent(stored);
              setRematch({ run: runRef.current });
            }}
          />
          <DeleteAllergen allergen={allergen} onDeleted={() => setDeleted(allergen.displayName)} />
        </>
      )}
    </main>
  );
}

// ---- the form ------------------------------------------------------------------------------------

/**
 * Without `allergen`, a new entry (POST), which then opens its own page; with it, every editable field
 * of that entry (PUT), reported to `onSaved` with the re-match progress the write answered. The PUT
 * replaces every field, so the stored entry is read first: if another Curator changed it since this
 * form was filled from it, nothing is written and `onStale` gets the stored copy. Text left in an Add
 * box is added on Save, so a phrase typed but not added is not lost.
 */
function AllergenForm({
  allergen,
  rematchPending = false,
  rematch,
  onSaved,
  onStale,
}: {
  allergen?: AllergenView;
  rematchPending?: boolean;
  /** The entry's re-match section, shown above Save (edit only). */
  rematch?: ReactNode;
  onSaved?: (written: AllergenView, rematch: RematchProgress) => void;
  onStale?: (stored: AllergenView) => void;
}) {
  const router = useRouter();
  const [values, setValues] = useState<Values>(() => toValues(allergen));
  const [drafts, setDrafts] = useState<Drafts>(NO_DRAFTS);
  const [errors, setErrors] = useState<Errors>({});
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<RematchProgress | null>(null);
  const busy = useRef(false);
  const creating = !allergen;

  const set =
    <F extends keyof Values>(field: F) =>
    (value: Values[F]) => {
      setValues((v) => ({ ...v, [field]: value }));
      setSaved(null);
    };
  const setError = (field: keyof Errors, message?: string) =>
    setErrors((e) => {
      const next = { ...e };
      if (message) next[field] = message;
      else delete next[field];
      return next;
    });

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return;
    setSaved(null);
    const lists = {
      synonyms: [...values.synonyms, ...newPhrases(values.synonyms, drafts.synonyms)],
      descriptionKeywords: [
        ...values.descriptionKeywords,
        ...newPhrases(values.descriptionKeywords, drafts.descriptionKeywords),
      ],
      excludePhrases: [
        ...values.excludePhrases,
        ...newPhrases(values.excludePhrases, drafts.excludePhrases),
      ],
    };
    const body = { displayName: values.displayName.trim(), tier: values.tier, ...lists };
    const key = values.key.trim().toLowerCase();
    const parsed = creating
      ? AllergenCreateInput.safeParse({ key, ...body })
      : AllergenUpdateInput.safeParse(body);
    const found: Errors = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const field = String(issue.path[0] ?? "form") as keyof Errors;
        found[field] ??= LIST_FIELDS.includes(field as ListField)
          ? listMessage(issue.path, issue.code, issue.message)
          : field === "displayName" && issue.code === "too_small"
            ? "Give the allergen a name."
            : issue.message;
      }
    }
    if (creating && RESERVED_KEYS.has(key)) found.key = "That key is reserved. Choose another.";
    for (const field of SPLIT_FIELDS) {
      const split = body[field].find((phrase) => SPLIT_PUNCTUATION.test(phrase));
      if (split) found[field] ??= phraseProblem(field, split) ?? undefined;
    }
    if (body.synonyms.length === 0 && body.descriptionKeywords.length === 0)
      found.synonyms ??= "Add at least one synonym or description keyword, or nothing will match.";
    if (Object.keys(found).length > 0 || !parsed.success) {
      setErrors(Object.keys(found).length ? found : { form: "Check the form." });
      return;
    }
    // Everything typed is in the lists now.
    setValues((v) => ({ ...v, ...lists }));
    setDrafts(NO_DRAFTS);

    busy.current = true;
    setPending(true);
    setErrors({});
    try {
      if (allergen) {
        const fresh = await listAllergens();
        if (!fresh.ok) {
          setErrors({ form: fresh.failure.message });
          return;
        }
        const stored = fresh.data.allergens.find((a) => a.id === allergen.id);
        if (!stored) {
          setErrors({
            form: "This allergen no longer exists; another Curator may have deleted it.",
          });
          return;
        }
        if (!sameEntry(stored, allergen)) {
          setValues(toValues(stored));
          onStale?.(stored);
          setErrors({ form: STALE });
          return;
        }
      }
      const result = allergen
        ? await updateAllergen(allergen.id, parsed.data as AllergenUpdateInput)
        : await createAllergen(parsed.data as AllergenCreateInput);
      if (!result.ok) {
        const fields = fieldErrors(result.failure) as Errors;
        if (result.failure.error === "conflict") fields.key = result.failure.message;
        setErrors(Object.keys(fields).length ? fields : { form: result.failure.message });
        return;
      }
      const written = result.data.allergen;
      if (creating) {
        // The new entry's own page shows its re-match status (from `rematchPending`) and the form.
        router.push(`${allergenHref(written.key)}?added=1`);
        return;
      }
      setValues(toValues(written));
      setSaved(result.data.rematch);
      onSaved?.(written, result.data.rematch);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const list = (field: ListField) => ({
    field,
    phrases: values[field],
    draft: drafts[field],
    error: errors[field],
    onDraft: (text: string) => {
      setDrafts((d) => ({ ...d, [field]: text }));
      setError(field);
    },
    onChange: (phrases: string[]) => {
      set(field)(phrases);
      setError(field);
    },
    onError: (message: string) => setError(field, message),
  });

  return (
    <form className={styles.form} onSubmit={onSubmit} noValidate data-testid="allergen-form">
      <fieldset disabled={pending} className={styles.fieldset}>
        {errors.form ? (
          <p role="alert" className="form-error">
            {errors.form}
          </p>
        ) : null}
        <section aria-labelledby="name-heading" className={editor.section}>
          <h2 id="name-heading">Name and tier</h2>
          {creating ? (
            <Field
              name="key"
              label="Key"
              autoCapitalize="none"
              spellCheck={false}
              value={values.key}
              onChange={(e) => set("key")(e.target.value)}
              hint="Lowercase letters, digits and single hyphens, such as tree-nuts. It is the entry’s address and never changes."
              error={errors.key}
            />
          ) : null}
          <Field
            name="displayName"
            label="Name"
            value={values.displayName}
            onChange={(e) => set("displayName")(e.target.value)}
            error={errors.displayName}
          />
          <fieldset
            className={editor.tiers}
            aria-describedby={errors.tier ? "tier-error" : undefined}
          >
            <legend>Tier</legend>
            {ALLERGEN_TIERS.map((t) => (
              <label key={t} className={editor.tier}>
                <input
                  type="radio"
                  name="tier"
                  value={t}
                  checked={values.tier === t}
                  onChange={() => set("tier")(t)}
                  aria-describedby={`tier-${t}-hint`}
                />
                <span>
                  <strong>{TIER_LABELS[t]}</strong>{" "}
                  <span id={`tier-${t}-hint`} className={editor.hint}>
                    {TIER_HINTS[t]}
                  </span>
                </span>
              </label>
            ))}
            {errors.tier ? (
              <p id="tier-error" className="field-error">
                {errors.tier}
              </p>
            ) : null}
          </fieldset>
        </section>
        <PhraseList
          {...list("synonyms")}
          title="Synonyms"
          one="synonym"
          hint="Words and phrases matched whole-word inside one ingredient of a label, such as soy lecithin."
        />
        <PhraseList
          {...list("descriptionKeywords")}
          title="Description keywords"
          one="keyword"
          hint="Matched whole-word in the food’s name, for foods without ingredient text and, for sensitivities, for every food. Shown as a food-category estimate."
        />
        <PhraseList
          {...list("excludePhrases")}
          title="Exclude phrases"
          one="phrase to exclude"
          hint="Phrases that contain a synonym but are not this allergen, such as cocoa butter for milk."
        />
        {rematch}
        <div className={styles.actions}>
          <button
            type="submit"
            className="primary"
            disabled={pending}
            aria-busy={pending || undefined}
          >
            {pending ? "Saving and re-matching…" : creating ? "Add allergen" : "Save and re-match"}
          </button>
          {saved ? (
            <span role="status" className="hint" data-testid="allergen-saved">
              {saved.done
                ? `Saved. Re-matched ${saved.processed} cached food${saved.processed === 1 ? "" : "s"}.`
                : rematchPending
                  ? "Saved. The re-match ran out of time with foods left: continue it above."
                  : "Saved, and the re-match has finished."}
            </span>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}

/**
 * One phrase list as chips, each with its own Remove, and an Add box under them. The box takes one
 * phrase or several separated by commas; Enter adds them without saving the form. Past eight phrases
 * the rest wait behind "Show all", and adding a phrase shows them all, so the new chip is in sight.
 */
function PhraseList({
  field,
  title,
  one,
  hint,
  phrases,
  draft,
  error,
  onDraft,
  onChange,
  onError,
}: {
  field: ListField;
  title: string;
  /** The singular the Add box names: "Add a synonym". */
  one: string;
  hint: string;
  phrases: string[];
  draft: string;
  error?: string;
  onDraft: (text: string) => void;
  onChange: (phrases: string[]) => void;
  onError: (message: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = `field-${field}`;
  const heading = `${field}-heading`;
  const shown = expanded ? phrases : phrases.slice(0, COLLAPSED);
  const article = /^[aeiou]/i.test(one) ? "an" : "a";

  function add() {
    const text = draft.trim();
    if (!text) {
      inputRef.current?.focus();
      return;
    }
    const fresh = newPhrases(phrases, text);
    if (fresh.length === 0) {
      const [first] = parsePhrases(text);
      onError(`“${first ?? text}” is already in ${title.toLowerCase()}.`);
      return;
    }
    for (const phrase of fresh) {
      const problem = phraseProblem(field, phrase);
      if (problem) {
        onError(problem);
        return;
      }
    }
    if (phrases.length + fresh.length > MAX_PHRASES) {
      onError("At most 200 phrases.");
      return;
    }
    onChange([...phrases, ...fresh]);
    onDraft("");
    setExpanded(true);
    inputRef.current?.focus();
  }

  function remove(index: number) {
    const next = phrases.filter((_, i) => i !== index);
    onChange(next);
    // Focus moves to the chip that took this one's place, or the one before, or the Add box.
    requestAnimationFrame(() => {
      const buttons = listRef.current?.querySelectorAll("button");
      const target = buttons?.[Math.min(index, (buttons?.length ?? 0) - 1)];
      (target ?? inputRef.current)?.focus();
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter") return;
    e.preventDefault(); // Enter adds the phrase; it does not save the form
    add();
  }

  return (
    <section aria-labelledby={heading} className={editor.section} data-testid={`phrases-${field}`}>
      <h2 id={heading}>{title}</h2>
      <p className={editor.hint}>{hint}</p>
      {phrases.length === 0 ? (
        <p className={editor.hint} data-testid="phrases-empty">
          None yet.
        </p>
      ) : (
        <ul ref={listRef} className={editor.chips} aria-labelledby={heading}>
          {shown.map((phrase, i) => (
            <li key={phrase} className={editor.chip}>
              <span data-testid="phrase">{phrase}</span>
              <button type="button" aria-label={`Remove ${phrase}`} onClick={() => remove(i)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {phrases.length > shown.length ? (
        <p className={editor.more}>
          Showing {shown.length} of {phrases.length}.{" "}
          <button type="button" onClick={() => setExpanded(true)}>
            Show all
          </button>
        </p>
      ) : null}
      <div className={`field ${editor.add}`}>
        <label htmlFor={id}>
          Add {article} {one}
        </label>
        <div className={editor.addRow}>
          <input
            ref={inputRef}
            id={id}
            name={field}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={draft}
            onChange={(e) => onDraft(e.target.value)}
            onKeyDown={onKeyDown}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-error` : `${id}-hint`}
          />
          <button type="button" onClick={add}>
            Add
          </button>
        </div>
        {error ? (
          <p id={`${id}-error`} className="field-error">
            {error}
          </p>
        ) : (
          <p id={`${id}-hint`} className="hint">
            Separate several with commas.
          </p>
        )}
      </div>
    </section>
  );
}

// ---- delete --------------------------------------------------------------------------------------

/**
 * Delete with confirmation: typing the key arms the button. The API refuses (409 allergen_avoided)
 * while any member avoids the allergen, so their alerts never vanish silently (#52).
 */
function DeleteAllergen({
  allergen,
  onDeleted,
}: {
  allergen: AllergenView;
  onDeleted: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const confirmed = typed.trim().toLowerCase() === allergen.key;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current || !confirmed) return;
    busy.current = true;
    setPending(true);
    setError(null);
    const result = await deleteAllergen(allergen.id);
    // A 404 means another Curator deleted it first: the entry is gone either way.
    if (result.ok || result.failure.error === "allergen_not_found") {
      onDeleted();
      return;
    }
    setError(deleteRefusal(result.failure));
    busy.current = false;
    setPending(false);
  }

  return (
    <section aria-labelledby="delete-heading" className={styles.danger}>
      <h2 id="delete-heading">Delete allergen</h2>
      <p>
        Deleting removes the entry and its matches from every food. It is refused while any member
        avoids this allergen.
      </p>
      {open ? (
        <form className={styles.form} onSubmit={onSubmit} noValidate>
          {error ? (
            <p role="alert" className="form-error" data-testid="delete-error">
              {error}
            </p>
          ) : null}
          <Field
            name="confirm-key"
            label={`Type the key (${allergen.key}) to confirm`}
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
              {pending ? "Deleting…" : `Delete ${allergen.displayName} permanently`}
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
          Delete allergen…
        </button>
      )}
    </section>
  );
}
