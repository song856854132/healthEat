# Changelog

## 0.2.0 (2026-12-02)

The first release with the product in it: accounts, food logging, the weekly summary, the allergen dictionary, and the Curator and Admin pages, in the v2 UI design.

- Accounts: register, log in and log out, with a 15-minute lock after 10 wrong passwords. Roles are Member, Curator and Admin (the first Admin comes from `ADMIN_USERNAMES`). Members edit their email and profile, open public profiles, and can delete their account with everything in it (T4, T7, T9a, T9b, T12, T27, T37, T41).
- Foods: USDA search and food details through a shared cache, with nutrients, portions, allergens and how often the food was logged this week (T3, T11, T24, T28, T36).
- Logging: log by search or by meal photo. Claude proposes foods and grams (20 photos a day), and the member confirms each item. Any day's log can be edited, and a double tap or a retry saves one entry (T6, T13, T29, T33, T45, #51).
- Home: visitors see this week's most-logged foods, top allergens and newest public profiles. Members see 7-day nutrient bands, today's calorie meter, allergen exposure, alerts for avoided allergens, and whole-food suggestions to close a gap (T10, T19, T25, T26, T30, T32).
- Allergens: the project's own dictionary, matched against USDA ingredients and descriptions. Members choose allergens to avoid or track (T11, T31). Curators edit allergens and review unmatched ingredient phrases (T21, T22, T35, T42), and can't delete an allergen members avoid (#52).
- Admin: list, suspend and delete accounts, and grant or revoke Curator and Admin (T21, T43).
- Pages: privacy policy, About, and a privacy notice until acknowledged (T12, T39). Focus outlines, 44px phone targets and phone-stacked tables app-wide (T34, T38, T40).
- Tests: coverage floors on the summary maths and the allergen matcher, a 403 test for every role guard, an end-to-end coaching-loop test on the real stack, and a paid photo eval (T14, T15, T16, T17, T18).

## 0.1.1 (2026-11-02)

- Release fix: the web production build no longer receives an empty `API_ORIGIN` from CI (the `v0.1.0` tag deployed the API but failed on the web with "Invalid rewrite found"); the release workflow passes the production API domain explicitly.

## 0.1.0 (2026-11-02, API only; web build failed)

- Monorepo scaffold: `apps/web` (Next.js 16), `apps/api` (Express 5), `packages/shared` (zod schemas). Plan task T2.
- Proxy spike: `/api/*` rewrite from the web origin to the Express service, cookie and 65 s acceptance tests, verified on Vercel previews 2026-11-02. Plan task T1.
- CI/CD: `ci` (checks), `preview` (per-PR Vercel deploys + Playwright), `staging` (fixed alias of `main`), `release` (production on `v*` tags), `claude` (PR review).
- Shared GCP dev VM scripts: `scripts/vm/bootstrap.sh`, `scripts/vm/user-setup.sh`.
