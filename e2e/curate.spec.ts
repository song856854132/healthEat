import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  AllergenListResponse,
  AllergenWriteResponse,
  CuratorProfileView,
  RematchProgress,
  UnmatchedListResponse,
} from "../packages/shared/src/index";
import type { AllergenView } from "../packages/shared/src/index";
import { expectPlaceholders, expectStackedRow, expectTableRow } from "./helpers";
import { CURATOR_PROFILE, DICTIONARY, GLUTEN_ID, MILK_ID, mockSession } from "./role-mocks";

// Lane B (T21 web half): Curator Home and the dictionary pages, /curate/allergens and
// /curate/allergens/[key] (design doc, Pages table: dictionary CRUD, re-match status and "Continue
// re-match"). The session and the routes are mocked (e2e/role-mocks.ts says why); each spec checks
// what the page sends as well as what it shows.

type Dictionary = { allergens: AllergenView[] };
type PhraseField = "synonyms" | "descriptionKeywords" | "excludePhrases";

/** The chips of one phrase list on the editor (T42). */
const phrases = (page: Page, field: PhraseField) =>
  page.getByTestId(`phrases-${field}`).getByTestId("phrase");

/** Types `text` (one phrase, or several separated by commas) into a list's Add box and presses Add. */
async function addPhrases(page: Page, field: PhraseField, text: string) {
  const section = page.getByTestId(`phrases-${field}`);
  await section.getByRole("textbox").fill(text);
  await section.getByRole("button", { name: "Add", exact: true }).click();
}

/** A Curator session with the dictionary served from `dictionary` (mutable, so writes can change it). */
async function asCurator(page: Page, dictionary: Dictionary = structuredClone(DICTIONARY)) {
  await mockSession(page, {
    username: "mock_curator",
    roles: ["member", "curator"],
    activeRole: "curator",
  });
  await page.route("**/api/allergens", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: AllergenListResponse.parse(dictionary) })
      : route.fallback(),
  );
  await page.route("**/api/curate/unmatched*", (route) =>
    route.fulfill({ json: UnmatchedListResponse.parse({ tokens: [], page: 1, total: 12 }) }),
  );
  await page.route("**/api/users/me/profiles/curator", (route) =>
    route.fulfill({ json: CURATOR_PROFILE }),
  );
  return dictionary;
}

test("Curator Home: dictionary health, an unfinished re-match to continue, your edits and the queue", async ({
  page,
}) => {
  const dictionary = await asCurator(page);
  const answers = [
    RematchProgress.parse({ done: false, processed: 100, remaining: 410 }),
    RematchProgress.parse({ done: true, processed: 410, remaining: 0 }),
  ];
  const rematches: string[] = [];
  await page.route("**/api/curate/allergens/*/rematch", (route) => {
    rematches.push(new URL(route.request().url()).pathname);
    const progress = answers.shift()!;
    if (progress.done) dictionary.allergens[0].rematchPending = false;
    return route.fulfill({ status: progress.done ? 200 : 202, json: progress });
  });

  await page.goto("/");
  const home = page.getByTestId("curator-home");
  await expect(home).toBeVisible({ timeout: 30_000 });
  // v2 UI design (T40): h1 "Dictionary", then Health, Unmatched ingredients, Edited by Curators and
  // Your work, in that order.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dictionary");
  await expect(home.getByRole("heading", { level: 2 })).toHaveText([
    "Health",
    "Unmatched ingredients",
    "Edited by Curators",
    "Your work",
  ]);
  await expect(page.getByTestId("count-allergens")).toHaveText("Allergens 2");
  await expect(page.getByTestId("count-synonyms")).toHaveText("Synonyms 5");
  const rows = page.getByTestId("dictionary-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Sensitivity");
  await expect(rows.nth(0)).toContainText("wheat, barley, rye");
  await expect(rows.nth(1).getByRole("link", { name: "Milk" })).toHaveAttribute(
    "href",
    "/curate/allergens/milk",
  );
  await expect(rows.nth(1)).toContainText("edited");
  await expect(page.getByTestId("curator-edits")).toContainText("Milk");
  await expect(page.getByTestId("your-edits")).toContainText("3 dictionary edits by you");
  await expect(page.getByTestId("unmatched-count")).toHaveText(
    "12 ingredient phrases matched no synonym and wait for review.",
  );
  await expect(page.getByTestId("unmatched-link")).toHaveText("Review unmatched ingredients");
  await expect(page.getByRole("link", { name: "Open the allergen list" })).toHaveAttribute(
    "href",
    "/curate/allergens",
  );

  // Only the unfinished entry is listed under "Re-match left unfinished", with its Continue.
  const unfinished = page.getByTestId("rematch-row");
  await expect(unfinished).toHaveCount(1);
  await expect(unfinished).toContainText("Gluten: Re-match unfinished");
  await expect(page.getByTestId("rematch-summary")).toContainText("1 re-match is unfinished");

  // Continue re-match: 202 with foods left, then 200 done.
  const resume = page.getByRole("button", { name: "Continue re-match for Gluten" });
  await resume.click();
  await expect(unfinished).toContainText("410 foods left to re-match");
  await resume.click();
  await expect(page.getByTestId("rematch-summary")).toHaveText(
    "Every cached food is matched against the current dictionary.",
  );
  await expect(unfinished).toContainText("Gluten: Re-match done");
  expect(rematches).toEqual([
    `/api/curate/allergens/${GLUTEN_ID}/rematch`,
    `/api/curate/allergens/${GLUTEN_ID}/rematch`,
  ]);

  await page.getByTestId("nav-dictionary").click();
  await expect(page).toHaveURL(/\/curate\/allergens$/, { timeout: 30_000 });
  await expect(page.getByTestId("allergen-row")).toHaveCount(2);
});

test("Curator Home: with two re-matches unfinished, one runs at a time and the other says what it waits for", async ({
  page,
}) => {
  const dictionary = structuredClone(DICTIONARY);
  dictionary.allergens[1].rematchPending = true;
  await asCurator(page, dictionary);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/curate/allergens/*/rematch", async (route) => {
    await held;
    return route.fulfill({
      json: RematchProgress.parse({ done: true, processed: 9, remaining: 0 }),
    });
  });

  await page.goto("/");
  await expect(page.getByTestId("rematch-row")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("rematch-summary")).toContainText("2 re-matches are unfinished");
  await expect(page.getByTestId("rematch-waits")).toHaveCount(0);

  await page.getByRole("button", { name: "Continue re-match for Gluten" }).click();
  const milk = page.getByTestId("rematch-row").nth(1);
  await expect(milk.getByRole("button", { name: "Continue re-match for Milk" })).toBeDisabled();
  await expect(milk.getByTestId("rematch-waits")).toHaveText(
    "Waits until the Gluten re-match finishes.",
  );

  release();
  await expect(page.getByTestId("rematch-row").nth(0)).toContainText("Re-match done");
  await expect(page.getByTestId("rematch-waits")).toHaveCount(0);
  await expect(milk.getByRole("button", { name: "Continue re-match for Milk" })).toBeEnabled();
  await expect(page.getByTestId("rematch-summary")).toContainText("1 re-match is unfinished");
});

// A Continue that fails releases the one-at-a-time lock, so the other entry's Continue is not stuck.
test("Curator Home: a failed Continue frees the other re-match", async ({ page }) => {
  const dictionary = structuredClone(DICTIONARY);
  dictionary.allergens[1].rematchPending = true;
  await asCurator(page, dictionary);
  await page.route("**/api/curate/allergens/*/rematch", (route) =>
    route.fulfill({ status: 503, json: { error: "database_unavailable" } }),
  );
  await page.goto("/");
  await expect(page.getByTestId("rematch-row")).toHaveCount(2, { timeout: 30_000 });
  await page.getByRole("button", { name: "Continue re-match for Gluten" }).click();
  await expect(page.getByTestId("rematch-row").nth(0).getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue re-match for Milk" })).toBeEnabled();
  await expect(page.getByTestId("rematch-waits")).toHaveCount(0);
});

test("Curator Home with an empty unmatched queue says none wait", async ({ page }) => {
  await asCurator(page);
  await page.route("**/api/curate/unmatched*", (route) =>
    route.fulfill({ json: UnmatchedListResponse.parse({ tokens: [], page: 1, total: 0 }) }),
  );
  await page.goto("/");
  await expect(page.getByTestId("unmatched-count")).toHaveText(
    "No ingredient phrases wait for review.",
    { timeout: 30_000 },
  );
});

// v2 UI design (T38): on a phone the dictionary tables are labelled lists, with nothing to scroll
// sideways. On Curator Home the re-match column moved to "Re-match left unfinished" (T40).
test("on a phone, Curator Home and the dictionary list each allergen with its column names", async ({
  page,
}) => {
  await asCurator(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByTestId("curator-home")).toBeVisible({ timeout: 30_000 });
  const homeRow = page.getByTestId("dictionary-row").first();
  await expectStackedRow(homeRow, ["Allergen", "Tier", "Synonyms", "Ingredient text"]);
  await expect(
    page.getByTestId("rematch-row").getByRole("button", { name: /Continue/ }),
  ).toBeVisible();

  await page.goto("/curate/allergens");
  await expect(page.getByTestId("allergen-row").first()).toBeVisible({ timeout: 30_000 });
  await expectStackedRow(page.getByTestId("allergen-row").first(), [
    "Allergen",
    "Tier",
    "Synonyms",
    "Keywords",
    "Excluded",
    "Source",
    "Re-match",
  ]);

  // On a wide screen both are tables again, with their column headers.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole("columnheader", { name: "Keywords" })).toBeVisible();
  await expectTableRow(page.getByTestId("allergen-row").first());
  await page.goto("/");
  await expect(page.getByRole("columnheader", { name: "Ingredient text" })).toBeVisible({
    timeout: 30_000,
  });
  await expectTableRow(page.getByTestId("dictionary-row").first());
});

test("Add allergen: checked before sending, a taken key is refused, and the new entry opens", async ({
  page,
}) => {
  const dictionary = await asCurator(page);
  const posted: unknown[] = [];
  await page.route("**/api/allergens", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as Omit<AllergenView, "id" | "source">;
    posted.push(body);
    if (body.key === "milk")
      return route.fulfill({
        status: 409,
        json: { error: "conflict", details: { fields: ["key"] } },
      });
    const allergen = {
      ...body,
      id: "64b000000000000000000003",
      source: "curator" as const,
      rematchPending: false,
    };
    dictionary.allergens.push(allergen);
    return route.fulfill({
      status: 201,
      json: AllergenWriteResponse.parse({
        allergen,
        rematch: { done: true, processed: 7, remaining: 0 },
      }),
    });
  });

  await page.goto("/curate/allergens");
  await page.getByRole("link", { name: "Add allergen" }).click();
  await expect(page).toHaveURL(/\/curate\/allergens\/new$/, { timeout: 30_000 });
  const form = page.getByTestId("allergen-form");

  // Nothing filled in: every problem is shown and nothing is sent.
  await form.getByRole("button", { name: "Add allergen" }).click();
  await expect(page.locator("#field-key-error")).toBeVisible();
  await expect(page.locator("#field-displayName-error")).toContainText("Give the allergen a name");
  await expect(page.locator("#field-synonyms-error")).toContainText("at least one synonym");
  await page.getByLabel("Key", { exact: true }).fill("Tree Nuts!");
  // Text left in an Add box is added on Save, and checked like any other phrase.
  await page.getByLabel("Add a synonym").fill("x".repeat(81));
  await form.getByRole("button", { name: "Add allergen" }).click();
  await expect(page.locator("#field-key-error")).toContainText("lowercase");
  await expect(page.locator("#field-synonyms-error")).toContainText("at most 80 characters");
  expect(posted).toHaveLength(0);

  // A key another entry holds.
  await page.getByLabel("Key", { exact: true }).fill("milk");
  await page.getByLabel("Name", { exact: true }).fill("Milk again");
  await page.getByLabel("Add a synonym").fill("whey");
  await form.getByRole("button", { name: "Add allergen" }).click();
  await expect(page.locator("#field-key-error")).toContainText("already exists");
  // The box's text became a chip when the form was sent.
  await expect(phrases(page, "synonyms")).toHaveText(["whey"]);
  await page.getByRole("button", { name: "Remove whey" }).click();

  // Phrases split on commas, trimmed, and repeats kept once; the tier is a choice.
  await page.getByLabel("Key", { exact: true }).fill("sesame");
  await page.getByLabel("Name", { exact: true }).fill("Sesame");
  await page.getByRole("radio", { name: /^Allergy or sensitivity/ }).check();
  await addPhrases(page, "synonyms", "sesame oil, tahini,  Sesame , TAHINI,");
  await expect(phrases(page, "synonyms")).toHaveText(["sesame oil", "tahini", "Sesame"]);
  await page.getByLabel("Add a keyword").fill("halva");
  await form.getByRole("button", { name: "Add allergen" }).click();
  // The create form opens the entry with ?added=1, which the page drops once the banner shows.
  await expect(page.getByTestId("allergen-added")).toContainText("Added to the dictionary", {
    timeout: 30_000,
  });
  await expect(page).toHaveURL(/\/curate\/allergens\/sesame$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Sesame");
  expect(posted.at(-1)).toEqual({
    key: "sesame",
    displayName: "Sesame",
    tier: "both",
    synonyms: ["sesame oil", "tahini", "Sesame"],
    descriptionKeywords: ["halva"],
    excludePhrases: [],
  });
});

test("Edit: every field but the key is sent, and a re-match that ran out of time is continued", async ({
  page,
}) => {
  await asCurator(page);
  const puts: unknown[] = [];
  await page.route(`**/api/allergens/${GLUTEN_ID}`, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = route.request().postDataJSON() as Partial<AllergenView>;
    puts.push(body);
    return route.fulfill({
      status: 202,
      json: AllergenWriteResponse.parse({
        allergen: {
          ...DICTIONARY.allergens[0],
          ...body,
          source: "curator",
          rematchPending: true,
        },
        rematch: { done: false, processed: 50, remaining: 20 },
      }),
    });
  });
  await page.route(`**/api/curate/allergens/${GLUTEN_ID}/rematch`, (route) =>
    route.fulfill({ json: { done: true, processed: 20, remaining: 0 } }),
  );

  await page.goto("/curate/allergens/gluten");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gluten", { timeout: 30_000 });
  await expect(page.getByLabel("Key", { exact: true })).toHaveCount(0); // the key never changes
  await expect(page.getByTestId("allergen-rematch")).toContainText("Re-match unfinished");
  await expect(phrases(page, "synonyms")).toHaveText(["wheat", "barley", "rye"]);
  await expect(page.getByRole("radio", { name: /^Sensitivity/ })).toBeChecked();

  await page.getByLabel("Name", { exact: true }).fill("Gluten (wheat, barley, rye)");
  await addPhrases(page, "synonyms", "spelt");
  await page.getByRole("button", { name: "Save and re-match" }).click();
  await expect(page.getByTestId("allergen-saved")).toContainText("ran out of time");
  expect(puts).toEqual([
    {
      displayName: "Gluten (wheat, barley, rye)",
      tier: "sensitivity",
      synonyms: ["wheat", "barley", "rye", "spelt"],
      descriptionKeywords: ["bread"],
      excludePhrases: ["buckwheat"],
    },
  ]);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Gluten (wheat, barley, rye)");
  const progress = page.getByTestId("allergen-rematch");
  await expect(progress).toContainText("20 foods left to re-match");

  // Editing on while continuing: the finished re-match does not reset the form.
  await addPhrases(page, "excludePhrases", "unsaved");
  await page.getByLabel("Add a phrase to exclude").fill("half typed");
  await progress.getByRole("button", { name: /Continue re-match/ }).click();
  await expect(progress).toContainText("Re-match done");
  await expect(phrases(page, "excludePhrases")).toHaveText(["buckwheat", "unsaved"]);
  await expect(page.getByLabel("Add a phrase to exclude")).toHaveValue("half typed");
});

test("a finished re-match says so, on the entry and in the list, and the form stops asking to continue it", async ({
  page,
}) => {
  await asCurator(page);
  await page.route(`**/api/allergens/${GLUTEN_ID}`, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = route.request().postDataJSON() as Partial<AllergenView>;
    return route.fulfill({
      status: 202,
      json: AllergenWriteResponse.parse({
        allergen: { ...DICTIONARY.allergens[0], ...body, rematchPending: true },
        rematch: { done: false, processed: 50, remaining: 20 },
      }),
    });
  });
  await page.route(`**/api/curate/allergens/${GLUTEN_ID}/rematch`, (route) =>
    route.fulfill({ json: { done: true, processed: 20, remaining: 0 } }),
  );

  await page.goto("/curate/allergens/gluten");
  await page.getByRole("button", { name: "Save and re-match" }).click({ timeout: 30_000 });
  const saved = page.getByTestId("allergen-saved");
  await expect(saved).toContainText("continue it above");
  const progress = page.getByTestId("allergen-rematch");
  await progress.getByRole("button", { name: /Continue re-match/ }).click();
  await expect(progress).toContainText("Re-match done");
  await expect(saved).not.toContainText("continue it above");
  await expect(saved).toContainText("re-match has finished");

  // The list keeps its table: only that row changes, and it says it is done.
  await page.goto("/curate/allergens");
  const row = page.getByTestId("allergen-row").first();
  await row
    .getByRole("button", { name: "Continue re-match for Gluten" })
    .click({ timeout: 30_000 });
  await expect(row).toContainText("Re-match done");
  await expect(page.getByTestId("allergen-table")).toBeVisible();
});

test("Save never writes back an entry another Curator changed after the page opened", async ({
  page,
}) => {
  const dictionary = await asCurator(page);
  const puts: unknown[] = [];
  await page.route(`**/api/allergens/${MILK_ID}`, (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    puts.push(route.request().postDataJSON());
    return route.fulfill({
      json: AllergenWriteResponse.parse({
        allergen: dictionary.allergens[1],
        rematch: { done: true, processed: 0, remaining: 0 },
      }),
    });
  });

  await page.goto("/curate/allergens/milk");
  await expect(phrases(page, "synonyms")).toHaveText(["whey", "casein"], { timeout: 30_000 });
  // This Curator adds a synonym and types another without adding it.
  await addPhrases(page, "synonyms", "lactalbumin");
  await page.getByLabel("Add a synonym").fill("ghee");
  // Meanwhile another Curator adds a synonym to the same entry.
  dictionary.allergens[1].synonyms.push("lactose");
  await page.getByLabel("Name", { exact: true }).fill("Milk (dairy)");
  await page.getByRole("button", { name: "Save and re-match" }).click();
  await expect(page.getByTestId("allergen-form").getByRole("alert")).toContainText(
    "changed since you opened it",
  );
  expect(puts).toEqual([]);
  // The form now shows the entry as stored, so saving again keeps the other Curator's synonym, and
  // what this Curator added waits in the Add box rather than being lost.
  await expect(phrases(page, "synonyms")).toHaveText(["whey", "casein", "lactose"]);
  await expect(page.getByLabel("Add a synonym")).toHaveValue("lactalbumin, ghee");
});

test("a phrase with punctuation the matcher splits ingredients on is refused, and so is the key new", async ({
  page,
}) => {
  await asCurator(page);
  const posted: unknown[] = [];
  await page.route("**/api/allergens", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posted.push(route.request().postDataJSON());
    return route.fulfill({ status: 500, json: { error: "unexpected" } });
  });
  await page.goto("/curate/allergens/new");
  const form = page.getByTestId("allergen-form");
  await page.getByLabel("Key", { exact: true }).fill("vitamin-d", { timeout: 30_000 });
  await expectPlaceholders(page); // T48
  await page.getByLabel("Name", { exact: true }).fill("Vitamin D");
  // Left in the Add boxes and sent with Save: refused, and the boxes keep the text to fix.
  await page.getByLabel("Add a synonym").fill("vit. d");
  await page.getByLabel("Add a phrase to exclude").fill("vitamin (d2)");
  await form.getByRole("button", { name: "Add allergen" }).click();
  await expect(page.locator("#field-synonyms-error")).toContainText("vit. d");
  await expect(page.locator("#field-excludePhrases-error")).toContainText("vitamin (d2)");
  await expect(page.getByLabel("Add a synonym")).toHaveValue("vit. d");
  // Pressing Add says the same before anything is sent.
  await page
    .getByTestId("phrases-excludePhrases")
    .getByRole("button", { name: "Add", exact: true })
    .click();
  await expect(page.locator("#field-excludePhrases-error")).toContainText("vitamin (d2)");
  await expect(phrases(page, "excludePhrases")).toHaveCount(0);

  await page.getByLabel("Key", { exact: true }).fill("new");
  await page.getByLabel("Add a synonym").fill("vitamin d");
  await page.getByLabel("Add a phrase to exclude").fill("");
  await form.getByRole("button", { name: "Add allergen" }).click();
  await expect(page.locator("#field-key-error")).toContainText("reserved");
  expect(posted).toEqual([]);
});

// v2 UI design (T42): each phrase list is chips with a Remove each and an Add box; Enter adds without
// saving, a repeat is refused, long lists wait behind "Show all", and the entry's re-match has its
// own section.
test("the editor's phrase chips: add with Enter or Add, refuse a repeat, remove with focus kept, and show all", async ({
  page,
}) => {
  const dictionary = structuredClone(DICTIONARY);
  dictionary.allergens[1].synonyms = Array.from({ length: 10 }, (_, i) => `milk part ${i + 1}`);
  await asCurator(page, dictionary);
  const writes: string[] = [];
  await page.route(`**/api/allergens/${MILK_ID}`, (route) => {
    writes.push(route.request().method());
    return route.fallback();
  });

  await page.goto("/curate/allergens/milk");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Milk", { timeout: 30_000 });
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "Name and tier",
    "Synonyms",
    "Description keywords",
    "Exclude phrases",
    "Re-match",
    "Delete allergen",
  ]);
  await expect(page.getByTestId("allergen-matched")).toHaveText(
    "Every cached food is matched against this entry as stored.",
  );
  await expect(page.getByTestId("phrases-descriptionKeywords")).toContainText("None yet.");

  // Ten synonyms: eight show, the rest behind Show all.
  const synonyms = phrases(page, "synonyms");
  await expect(synonyms).toHaveCount(8);
  const more = page.getByTestId("phrases-synonyms").getByText("Showing 8 of 10.");
  await expect(more).toBeVisible();
  await page.getByRole("button", { name: "Show all" }).click();
  await expect(synonyms).toHaveCount(10);

  // Enter adds and keeps focus in the box; it does not save the form.
  const box = page.getByLabel("Add a synonym");
  await box.fill("whey");
  await box.press("Enter");
  await expect(synonyms).toHaveCount(11);
  await expect(synonyms.last()).toHaveText("whey");
  await expect(box).toHaveValue("");
  await expect(box).toBeFocused();
  expect(writes).toEqual([]);

  // A repeat (in any case) is refused on the box; typing again clears the message.
  await box.fill("WHEY");
  await box.press("Enter");
  await expect(page.locator("#field-synonyms-error")).toHaveText("“WHEY” is already in synonyms.");
  await expect(box).toHaveAttribute("aria-invalid", "true");
  await box.fill("casein");
  await expect(page.locator("#field-synonyms-error")).toHaveCount(0);

  // Remove: the chip goes and focus moves to the one that took its place.
  await page.getByRole("button", { name: "Remove milk part 2" }).click();
  await expect(synonyms).toHaveCount(10);
  await expect(page.getByRole("button", { name: "Remove milk part 3" })).toBeFocused();
  expect(writes).toEqual([]);

  // No page scrolls sideways at phone width.
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

// The Add box refuses what could never match before anything is sent, and keeps what was typed.
test("the Add box: commas alone, phrases the matcher cannot read, a synonym an exclude phrase would hide, a pasted list", async ({
  page,
}) => {
  const dictionary = structuredClone(DICTIONARY);
  dictionary.allergens[1].synonyms = Array.from({ length: 10 }, (_, i) => `milk part ${i + 1}`);
  await asCurator(page, dictionary);
  const writes: string[] = [];
  await page.route(`**/api/allergens/${MILK_ID}`, (route) => {
    writes.push(route.request().method());
    return route.fallback();
  });
  await page.goto("/curate/allergens/milk");
  const synonyms = phrases(page, "synonyms");
  await expect(synonyms).toHaveCount(8, { timeout: 30_000 });
  const box = page.getByLabel("Add a synonym");
  const error = page.locator("#field-synonyms-error");

  // Adding to a collapsed list shows them all, so the new chip is in sight.
  await addPhrases(page, "synonyms", "whey");
  await expect(synonyms).toHaveCount(11);
  await expect(synonyms.last()).toHaveText("whey");
  await expect(page.getByTestId("phrases-synonyms").getByText(/^Showing/)).toHaveCount(0);

  // Commas alone add nothing and say nothing.
  await box.fill(", ,");
  await box.press("Enter");
  await expect(error).toHaveCount(0);
  await expect(box).toHaveValue("");

  // Too long, or nothing the matcher reads: refused, announced, and the text stays.
  await addPhrases(page, "synonyms", "x".repeat(81));
  await expect(error).toHaveText("Each phrase is at most 80 characters.");
  await expect(error).toHaveAttribute("role", "alert");
  await expect(box).toHaveValue("x".repeat(81));
  await addPhrases(page, "synonyms", "®");
  await expect(error).toContainText("has no letters or digits");
  await expect(synonyms).toHaveCount(11);

  // An exclude phrase that would hide a synonym (the matcher masks it first) is refused.
  const excludes = await phrases(page, "excludePhrases").allTextContents();
  await addPhrases(page, "excludePhrases", "whey");
  await expect(page.locator("#field-excludePhrases-error")).toContainText(
    "The exclude phrase “whey” hides the synonym “whey”",
  );
  await expect(phrases(page, "excludePhrases")).toHaveText(excludes);

  // A list pasted one phrase per line keeps its lines apart.
  await box.fill("");
  await box.evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "ghee\nwhey protein\ncurds");
    el.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(box).toHaveValue("ghee, whey protein, curds");
  await box.press("Enter");
  await expect(synonyms).toHaveCount(14);

  // A long unbroken phrase wraps inside its chip at phone width; Remove stays one line.
  await addPhrases(page, "synonyms", "y".repeat(80));
  await page.setViewportSize({ width: 360, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
  const lines = await page
    .getByRole("button", { name: `Remove ${"y".repeat(80)}` })
    .evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    });
  expect(lines).toBe(1);
  expect(writes).toEqual([]);
});

test("a Curator viewing as Member still opens the dictionary: pages admit by roles, not the view", async ({
  page,
}) => {
  await mockSession(page, {
    username: "mock_curator",
    roles: ["member", "curator"],
    activeRole: "member",
  });
  await page.route("**/api/allergens", (route) => route.fulfill({ json: DICTIONARY }));
  await page.goto("/curate/allergens");
  await expect(page.getByTestId("allergen-row")).toHaveCount(2, { timeout: 30_000 });
  await expect(page.getByTestId("role-required")).toHaveCount(0);
});

test("Delete is refused while members avoid the allergen, then goes through", async ({ page }) => {
  await asCurator(page);
  let avoided = true;
  await page.route(`**/api/allergens/${MILK_ID}`, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    return avoided
      ? route.fulfill({ status: 409, json: { error: "allergen_avoided", details: { members: 3 } } })
      : route.fulfill({ status: 204 });
  });

  await page.goto("/curate/allergens/milk");
  await page.getByRole("button", { name: "Delete allergen…" }).click({ timeout: 30_000 });
  const confirm = page.getByRole("button", { name: "Delete Milk permanently" });
  await expect(confirm).toBeDisabled();
  await expectPlaceholders(page); // T48
  await page.getByLabel(/Type the key/).fill("milk");
  await confirm.click();
  await expect(page.getByTestId("delete-error")).toContainText("3 members avoid this allergen");
  await expect(page.getByTestId("delete-error")).toContainText("Nothing was deleted");

  avoided = false;
  await confirm.click();
  await expect(page.getByTestId("allergen-deleted")).toContainText(
    "Milk is no longer in the dictionary",
  );
});

test("an unknown key says so, and a malformed key is a 404", async ({ page }) => {
  await asCurator(page);
  await page.goto("/curate/allergens/no-such-thing");
  await expect(page.getByTestId("allergen-missing")).toContainText("no-such-thing", {
    timeout: 30_000,
  });
  const res = await page.goto("/curate/allergens/Not_A_Key");
  expect(res?.status()).toBe(404);
});

test("the Curator profile on /profile: counters shown, details saved", async ({ page }) => {
  await asCurator(page);
  const puts: unknown[] = [];
  await page.route("**/api/users/me/profiles/curator", (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: CURATOR_PROFILE });
    const body = route.request().postDataJSON() as Partial<CuratorProfileView>;
    puts.push(body);
    return route.fulfill({ json: CuratorProfileView.parse({ ...CURATOR_PROFILE, ...body }) });
  });
  await page.goto("/profile");
  const section = page.getByTestId("curator-profile");
  await expect(section.getByTestId("curator-counters")).toContainText("3 dictionary edits", {
    timeout: 30_000,
  });
  await expectPlaceholders(page); // T48
  // T47: the section links to the Curator's own work.
  await expect(section.getByRole("link", { name: "Open the dictionary" })).toHaveAttribute(
    "href",
    "/curate/allergens",
  );
  await expect(section.getByRole("link", { name: "Unmatched queue" })).toHaveAttribute(
    "href",
    "/curate/unmatched",
  );
  await section.getByLabel("Credentials (optional)").fill("RD");
  await section.getByLabel("Specialties (optional)").fill("dairy,  FODMAP ,");
  await section.getByRole("checkbox", { name: /newest public profiles/ }).check();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect(puts).toEqual([
    { credentials: "RD", bio: null, specialties: ["dairy", "FODMAP"], publicListing: true },
  ]);
  await expect(page.getByTestId("admin-profile")).toHaveCount(0);
});

test("the Curator profile is never saved to an account another tab signed in to meanwhile", async ({
  page,
}) => {
  const session = await mockSession(page, {
    username: "mock_curator",
    roles: ["member", "curator"],
    activeRole: "curator",
  });
  const puts: unknown[] = [];
  await page.route("**/api/users/me/profiles/curator", (route) => {
    if (route.request().method() === "PUT") puts.push(route.request().postDataJSON());
    return route.fulfill({ json: CURATOR_PROFILE });
  });
  await page.goto("/profile");
  const section = page.getByTestId("curator-profile");
  await expect(section.getByTestId("curator-counters")).toBeVisible({ timeout: 30_000 });
  // Bio and specialties are public whatever the listing box says; the form says so.
  await expect(page.locator("#field-bio-hint")).toContainText("public profile");
  await expect(page.locator("#field-specialties-hint")).toContainText("public profile");
  await section.getByLabel("Bio (optional)").fill("Meant for mock_curator");
  await section.getByRole("checkbox", { name: /newest public profiles/ }).check();

  // Another tab logs in as a different Curator; this page still shows mock_curator.
  session.username = "other_curator";
  await section.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("nav-username")).toHaveText("other_curator", { timeout: 30_000 });
  expect(puts).toEqual([]);
});
