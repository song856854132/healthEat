# healthEat UML: data model and request flows

This file has two parts. The class diagram below covers the user and domain models in
`apps/api/src/models/` and their join collections. It leaves out five supporting collections with no
relationships of their own: LoginAttempt (failed-login counters), SearchCache (cached USDA search pages),
PublicFeedSnapshot (the anonymous Home feed), VisionDailyTotal (the app-wide daily photo-call cap) and
DictionarySeed (which seed allergens were written). The sequence diagrams under
[How the app works](#how-the-app-works-uml-sequence-diagrams) show, for each basic function, the order
in which the browser, the API, the database and the outside services talk.
The repository wiki page [Design](https://github.com/song856854132/healthEat/wiki/Design) shows the
same diagrams, as the course rubric asks. This file is their source: when a model or a flow changes,
update this file and copy it to the wiki.

```mermaid
classDiagram
  direction LR

  class User {
    ObjectId _id
    String username
    String email
    String passwordHash
    String[] roles
    String activeRole
    String status
    Date privacyAckAt
    Boolean deletionPending
    Date createdAt
  }
  class MemberProfile {
    ObjectId userId
    String sex
    Number birthYear
    Number heightCm
    Number weightKg
    String activityLevel
    Object calorieBand
    String timezone
    String phone
    Boolean publicLogs
    Boolean showPhoneOnProfile
    Object visionUsage
  }
  class CuratorProfile {
    ObjectId userId
    String credentials
    String bio
    String[] specialties
    Boolean publicListing
    Number editsCount
    Date lastEditAt
  }
  class AdminProfile {
    ObjectId userId
    Number grantsCount
    Date lastAuditAt
    String internalNote
  }
  class Food {
    Number fdcId
    String description
    String dataType
    String brandOwner
    String ingredientsText
    Nutrient[] nutrients
    ServingSize[] servingSizes
    Date fetchedAt
  }
  class LogEntry {
    ObjectId userId
    Number fdcId
    String date
    String meal
    Number grams
    String source
    Number confidence
    String photoBatchId
    String requestId
  }
  class Allergen {
    String key
    String displayName
    String tier
    String[] synonyms
    String[] descriptionKeywords
    String[] excludePhrases
    String source
    ObjectId updatedBy
    Number rematchCursor
  }
  class IngredientToken {
    String token
    Number count
    Number[] sampleFdcIds
    String status
    ObjectId reviewedBy
    Date reviewedAt
  }
  class UserAllergen {
    ObjectId userId
    ObjectId allergenId
    String mode
    Number weeklyThreshold
  }
  class FoodAllergen {
    Number fdcId
    ObjectId allergenId
    String matchKind
    String matchedSynonym
    Date matchedAt
  }
  class IngredientTokenFood {
    String token
    Number fdcId
  }

  User "1" -- "1" MemberProfile : every account
  User "1" -- "0..1" CuratorProfile : curator role
  User "1" -- "0..1" AdminProfile : admin role
  User "1" --> "*" LogEntry : logs
  Food "1" --> "*" LogEntry : logged as
  User "1" --> "*" Allergen : edits (updatedBy)
  User "1" --> "*" IngredientToken : reviews (reviewedBy)
  User "1" --> "*" UserAllergen
  Allergen "1" --> "*" UserAllergen
  Food "1" --> "*" FoodAllergen
  Allergen "1" --> "*" FoodAllergen
  IngredientToken "1" --> "*" IngredientTokenFood
  Food "1" --> "*" IngredientTokenFood
```

## How the diagram meets the rubric (graduate tier)

| Rubric item | Where it is in the model |
|---|---|
| 3 user models, each with an attribute of its own | **MemberProfile** has body details, `publicLogs` and `visionUsage`. **CuratorProfile** has `credentials`, `specialties` and `editsCount`. **AdminProfile** has `grantsCount`, `lastAuditAt` and `internalNote`. Each one hangs off **User** by `userId`. |
| 3 domain models | **Food** is the local cache of USDA FoodData Central items. **LogEntry** is a food a member logged. **Allergen** is the project's allergen dictionary. **IngredientToken** is an ingredient phrase no allergen matched yet. |
| 2 one-to-many relationships | **User → LogEntry** (a member's food log). **User (Curator) → Allergen** (`updatedBy`, who last edited each entry). **User (Curator) → IngredientToken** (`reviewedBy`). |
| 2 many-to-many relationships | **User ↔ Allergen** through **UserAllergen**: what a member avoids or tracks, with `mode` and `weeklyThreshold`. **Food ↔ Allergen** through **FoodAllergen**: which allergens each food contains and why, with `matchKind` and `matchedSynonym`. Also **IngredientToken ↔ Food** through **IngredientTokenFood**. |

Food links to other collections by `fdcId`, the USDA id, and not by `_id`. A food is fetched from USDA on
demand, so the same id is stable across the remote API and the local cache.

## How the app works (UML sequence diagrams)

These diagrams show, in order, which part talks to which when someone uses the basic functions. The
cast is the same in each:

- **Browser**: the React page from `apps/web`.
- **Next.js**: the web app on Vercel. Its rewrite forwards every `/api/...` call to the API.
- **Express API**: `apps/api` on Vercel.
- **MongoDB Atlas**: the database. Messages name the Mongoose model they read or write.
- **USDA FoodData Central** and the **Claude API**: the two outside services.

Solid arrows are calls and dashed arrows are answers. Diagram 1 draws the Next.js rewrite and the
Express middleware once. Diagrams 2 to 9 draw the browser talking to the API directly, but every one of
those calls goes through the rewrite and the part of the diagram 1 chain its route uses. The `Code:` line
under each diagram names the files to open.

### 1. Every API request

Every browser call goes to the same origin and through the Next.js rewrite into Express. Each route then
takes only its part of the chain, shown by the `opt` boxes. `GET /api/health` and the spike test routes
skip the database, while `GET /api/health/db` uses it on purpose to prove the connection.
Search, the allergen list and the public Home skip the session, so a signed-in visitor's rolling session
is not rewritten on every search. Member, Curator and Admin routes add the sign-in and role checks.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (React page)
  participant N as Next.js on Vercel
  participant A as Express API on Vercel
  participant D as MongoDB Atlas

  B->>N: apiFetch /api/... (same origin, cookies he_sid and he_privacy_ack)
  N->>A: rewrite /api/:path* to API_ORIGIN/api/:path*
  A->>A: express.json (bad JSON 400, over 1 MB 413), cookieParser
  A->>A: secretsGuard: placeholder SESSION_SECRET on a deployment answers 503 secret_unconfigured (the /api/health routes pass)
  opt every route except GET /api/health and the spike routes (requireDb)
    A->>D: connectDb, one cached connection per instance
    alt connection ready
      D-->>A: connected, the request goes on
    else MONGODB_URI or MONGODB_DB missing or invalid
      A-->>B: 503 database_unconfigured or database_misconfigured (through the proxy)
    else no answer within 5 s
      A-->>B: 503 database_unavailable (through the proxy)
    end
  end
  opt session routes: auth, users, admin, curate, logs, vision, GET /api/foods/:fdcId, allergen writes
    A->>D: sessionMiddleware: read the sessions document named by he_sid
  end
  opt route needs a signed-in account (requireAuth, requireRole)
    A->>A: requireSession: no userId in the session answers 401 unauthenticated
    A->>D: loadUser: User.findById
    A->>A: user gone 401, suspended or deleting 403 (session destroyed)
    A->>A: requireRole checks roles, else 403 forbidden
  end
  A->>A: route handler parses the input with the shared zod schema
  A->>D: service reads and writes collections
  D-->>A: documents
  A-->>N: JSON checked against the shared response schema
  N-->>B: same response
  Note over B,A: errorHandler maps failures: ZodError 400 validation_error,<br/>duplicate key 409 conflict, database 503, anything else 500
  Note over B: a 401 unauthenticated tells<br/>AuthProvider the visitor is signed out
```

Code: `apps/web/app/lib/api.ts`, `apps/web/next.config.ts`, `apps/api/src/app.ts`,
`apps/api/src/middleware/{secrets,auth,error}.ts`, `apps/api/src/lib/{db,session}.ts`

### 2. Register, log in, who am I, log out

Register and log in both end by starting a session: its data lives in the `sessions` collection, and the
browser holds only a signed cookie with the session id. The app asks `GET /api/auth/me` who is signed in.

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor
  participant B as Browser (React page)
  participant A as Express API
  participant D as MongoDB Atlas

  alt Register
    V->>B: fills /register (username, email, password, time zone)
    B->>B: RegisterInput.safeParse
    B->>A: POST /api/auth/register
    A->>A: RegisterInput.parse (400 validation_error)
    A->>A: a name in ADMIN_USERNAMES answers 409 username_reserved
    A->>A: bcrypt hash, cost 12
    A->>D: User.create (roles member, status active)
    A->>D: MemberProfile.create with the time zone (the User is removed if this fails)
  else Log in
    V->>B: fills /login (username, password)
    B->>A: POST /api/auth/login
    A->>D: LoginAttempt.findOneAndUpdate: add 1 for this name and IP
    A->>A: more than 10 tries in 15 min answers 429 too_many_attempts
    A->>D: User.findOne with passwordHash
    A->>A: bcrypt.compare, wrong or unknown answers 401 invalid_credentials
    A->>D: LoginAttempt delete (a success resets the counter)
    A->>D: deletion pending: finish the account deletion, then 403 (called off for the last usable admin)
    A->>A: suspended answers 403
    A->>D: a name in ADMIN_USERNAMES gets admin in roles and an AdminProfile
  end
  A->>D: regenerate the session, save userId in sessions (14 days, rolling)
  A-->>B: 201 or 200 MeResponse, Set-Cookie he_sid (signed, httpOnly, sameSite lax)
  B->>B: AuthProvider keeps the account, router.replace to Home
  Note over B,A: on every page load and<br/>whenever the tab regains focus
  B->>A: GET /api/auth/me (requireAuth)
  A-->>B: 200 MeResponse, or 401 (no session) or 403 (suspended or deleting): the page treats the visitor as signed out
  opt Log out
    B->>A: POST /api/auth/logout
    A->>D: delete the sessions document
    A-->>B: 200, he_sid cleared
  end
```

Code: `apps/web/app/{register,login}/page.tsx`, `apps/web/app/use-auth-form.tsx`,
`apps/web/app/auth-context.tsx`, `apps/api/src/routes/auth.ts`,
`apps/api/src/services/{auth,throttle,roles}.ts`, `apps/api/src/lib/password.ts`

### 3. Search foods

The URL holds the search, so a reload or a shared link shows the same results. The API answers from its
one-hour search cache when it can and asks USDA otherwise.

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor or Member
  participant B as Browser (search page)
  participant A as Express API
  participant D as MongoDB Atlas
  participant U as USDA FoodData Central

  V->>B: types oats and submits
  B->>B: router.push to /search?q=oats, readCriteria cleans q, type and page
  B->>A: GET /api/foods/search?q=oats (no session needed)
  A->>A: FoodSearchQuery.parse (400 validation_error)
  A->>D: SearchCache.findOne by query, type and page
  alt stored under 1 h ago
    D-->>A: cached page
  else missing or older
    opt no USDA_API_KEY on a deployment
      A-->>B: 503 usda_unconfigured (no stored-page fallback)
    end
    A->>U: GET /foods/search (key USDA_API_KEY, 8 s timeout)
    alt USDA answers
      U-->>A: foods
      A->>A: keep id, description, brand, ingredients, kcal, protein, fat and carbs
      A->>D: SearchCache upsert (deleted after 24 h)
    else USDA answers 400 or 404
      A->>A: an empty page of results
    else USDA down or over quota, a copy is stored
      A->>A: serve the stored page with cached true
    else USDA down, nothing stored
      A-->>B: 503 usda_unavailable
    end
  end
  A-->>B: FoodSearchResponse
  B-->>V: rows linking to /details/:fdcId, a Log this link on each, the pager
```

Code: `apps/web/app/search/{page,search-form,results}.tsx`, `apps/web/app/lib/foods.ts`,
`apps/api/src/routes/foods.ts`, `apps/api/src/services/usda.ts`

### 4. Food details

One food request brings the USDA data, the allergens the food contains and the "On healthEat" counts.
The first time a food is fetched, the API matches it against the allergen dictionary and stores the
result. The "Contains X, which you avoid" warning is worked out in the browser from the member's own
settings. If USDA is down, a stored copy is served, and with none the answer is 404 or 503.

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor or Member
  participant B as Browser (Details page)
  participant A as Express API
  participant D as MongoDB Atlas
  participant U as USDA FoodData Central

  V->>B: opens /details/2001 (an old /food/2001 link answers 308 to here)
  B->>B: the server page checks the id, notFound if it is not a number
  par who is this
    B->>A: GET /api/auth/me
    A-->>B: MeResponse or 401
  and the food
    B->>A: GET /api/foods/2001 (reads a session if there is one, never 401)
    A->>D: Food.findOne by fdcId
    alt stored under 30 days ago
      A->>D: FoodAllergen.find by fdcId, then Allergen.find
    else missing or older
      opt no USDA_API_KEY on a deployment
        A-->>B: 503 usda_unconfigured (no stored-copy fallback)
      end
      A->>U: GET /food/2001
      U-->>A: food with ingredients and nutrients
      A->>D: Food upsert, fetchedAt now
      A->>D: matchAndStore reads the Allergen dictionary
      A->>A: match synonyms in the ingredients, skip excludePhrases
      A->>D: FoodAllergen bulkWrite (delete old rows, one row per match)
      A->>D: Food sets allergensMatchedAt
      A->>D: IngredientTokenFood and IngredientToken for phrases no allergen matched
    end
    A->>D: localStatsFor: LogEntry aggregate over the last 7 days
    A->>D: signed-in viewers only: MemberProfile with publicLogs, then User names
    A-->>B: FoodDetailsResponse with allergens and localStats
  and a member's settings, as soon as /me answers
    B->>A: GET /api/users/me/allergens
    A->>D: UserAllergen.find by userId, Allergen.find
    A-->>B: avoid and track settings
  end
  B->>B: for a member, the food's allergens that the member avoids
  B-->>V: nutrients, allergens, On healthEat counts, Contains X which you avoid
```

Code: `apps/web/app/details/[fdcId]/{page,food-view}.tsx`, `apps/api/src/routes/foods.ts`,
`apps/api/src/services/{usda,dictionary,foodStats}.ts`

### 5. Log a food

"Log this" on Details writes one LogEntry. The browser sends a `requestId` with it, so pressing Log
twice or retrying after a dropped answer saves one entry, not two.

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant B as Browser (Details page)
  participant A as Express API
  participant D as MongoDB Atlas

  M->>B: enters grams and meal, presses Log
  B->>B: grams at least 0.1, LogEntryCreateInput.safeParse
  B->>B: reuse the requestId of an unanswered try, else make a new one
  B->>A: POST /api/users/me/logs (fdcId, date, meal, grams, requestId)
  alt no session
    A-->>B: 401 unauthenticated
    B-->>M: Log in or create an account to log this food
  else signed in, not a member
    A-->>B: 403 forbidden
  else member
    A->>D: LogEntry.findOne by userId and requestId
    alt this requestId was already logged
      A-->>B: 200 with the first entry (409 request_id_conflict if the details differ)
    else new
      A->>D: MemberProfile time zone, a date after today answers 400 date_in_future
      A->>D: getFood: Food cache or USDA, as on Details
      A->>D: LogEntry.create (source search, confidence 1)
      Note over A,D: two copies at once: the unique index on userId and requestId<br/>fails the second insert, which reads back the first entry
      A->>D: UserAllergen with mode avoid, then Allergen keys
      A-->>B: 201 entry and alerts (the food's allergens this member avoids)
    end
  end
  B-->>M: Logged 150 g, plus an alert if the food has an allergen the member avoids
  B->>A: GET /api/foods/2001 again for fresh On healthEat counts
```

Code: `apps/web/app/details/[fdcId]/log-form.tsx`, `apps/web/app/lib/foods.ts`,
`apps/api/src/routes/users.ts`, `apps/api/src/services/logs.ts`

### 6. Home

Home asks who is signed in, then loads one of two things. A visitor gets the public feed, rebuilt at
most every 5 minutes. A member gets the week's summary, worked out from the member's logs on each visit.

```mermaid
sequenceDiagram
  autonumber
  actor V as Visitor or Member
  participant B as Browser (Home page)
  participant A as Express API
  participant D as MongoDB Atlas

  B->>A: GET /api/auth/me
  A-->>B: MeResponse or 401
  Note over B: an account whose active role is<br/>Curator or Admin gets that role's Home instead
  alt Visitor (signed out)
    B->>A: GET /api/home/public (no session)
    A->>D: PublicFeedSnapshot.findById public-home
    alt built under 5 min ago
      D-->>A: snapshot
    else older
      A->>D: claim the rebuild (updateOne on the old builtAt)
      A->>D: LogEntry aggregate for the week, Food, FoodAllergen, Allergen, opted-in members and listed curators, User
      A->>D: save the snapshot (other requests serve the old one meanwhile)
    end
    A->>D: every request: re-read User, MemberProfile and CuratorProfile for the listed names
    A->>A: drop anyone who opted out, left the listing or was suspended since
    A-->>B: most logged foods, common allergens, listed members
  else Member
    B->>A: GET /api/users/me/summary (requireAuth, member)
    A->>D: MemberProfile (time zone, body details, calorieBand)
    A->>D: LogEntry.find for the 7 days ending today
    A->>D: Food.find for the logged foods (nutrients)
    A->>D: FoodAllergen and Allergen for those foods
    A->>D: UserAllergen.find, populate Allergen
    A->>A: nutrient bands, calorie meter, days logged
    A->>A: tracked allergens: this week's hits against weeklyThreshold
    A->>A: avoided allergens in today's foods become alerts
    A-->>B: SummaryResponse
  end
  B-->>V: visitor: example week and public feed. member: alerts, calorie meter, bands, exposure
```

Code: `apps/web/app/home-view.tsx`, `apps/web/app/lib/home.ts`, `apps/api/src/routes/{home,users}.ts`,
`apps/api/src/services/{home,summary}.ts`

### 7. Photo log

Claude only proposes the foods in a photo and saves nothing. The browser looks each one up in USDA
search, the member confirms, and each item is saved through the same endpoint as "Log this".

```mermaid
sequenceDiagram
  autonumber
  actor M as Member
  participant B as Browser (day log page)
  participant A as Express API
  participant D as MongoDB Atlas
  participant C as Claude API
  participant U as USDA FoodData Central

  M->>B: picks a meal photo
  B->>B: canvas resize to a JPEG of at most 700 KB, preview
  M->>B: presses Send
  B->>A: GET /api/auth/me (still signed in)
  B->>A: POST /api/vision/meal (image, mediaType)
  A->>A: requireAuth, member role, VisionMealInput.parse
  A->>A: a photo over 700,000 bytes answers 413 image_too_large
  A->>A: no ANTHROPIC_API_KEY answers 503 vision_unavailable
  A->>D: VisionDailyTotal takes one of 300 calls for this UTC day, else 503
  A->>D: MemberProfile.visionUsage takes one of 20 photos today, else 429 vision_limit
  A->>C: messages.parse with VISION_MODEL, the system prompt and a structured output schema
  alt Claude answers
    C-->>A: items (name, search query, grams, confidence)
    A-->>B: items and remainingToday (nothing saved)
  else timeout, failure or refusal
    A->>D: refund the member's photo (up to 10 a day)
    A-->>B: 504, 502 or 422
  end
  loop each item, 3 at a time
    B->>A: GET /api/foods/search?q=the item's query
    A->>D: SearchCache
    opt not cached in the last hour
      A->>U: GET /foods/search
    end
    A-->>B: matches, the top 3 offered, the first preselected
  end
  M->>B: checks foods and grams, presses Log
  loop each item, one at a time
    B->>A: POST /api/users/me/logs (source photo, confidence, photoBatchId, requestId)
    A->>D: LogEntry.create, as in Log a food
    A-->>B: 201 entry and alerts
  end
  B-->>M: entries added to the day log, alerts merged
```

Code: `apps/web/app/log/[date]/photo-confirm.tsx`, `apps/web/app/lib/{image,vision}.ts`,
`apps/api/src/routes/vision.ts`, `apps/api/src/services/{vision,visionUsage}.ts`

### 8. A Curator edits the allergen dictionary

A dictionary edit changes which foods contain the allergen, so the API re-matches every stored food in
the same request, 500 at a time. When the 60-second budget runs out first, the page offers "Continue
re-match". The unmatched queue feeds the dictionary from ingredient phrases no allergen matched yet.

```mermaid
sequenceDiagram
  autonumber
  actor K as Curator
  participant B as Browser (curate pages)
  participant A as Express API
  participant D as MongoDB Atlas

  K->>B: edits Soy on /curate/allergens/soy, presses Save
  B->>B: AllergenUpdateInput.safeParse
  B->>A: GET /api/auth/me, then GET /api/allergens
  B->>B: stop if another curator changed Soy since the page loaded
  B->>A: PUT /api/allergens/:id (synonyms, excludePhrases, keywords)
  A->>A: requireAuth, requireRole curator (403), AllergenUpdateInput.parse
  A->>D: Allergen.updateOne (source curator, updatedBy, rematchCursor 0)
  loop batches of 500 foods by fdcId, within 60 s
    A->>D: Food.find from the cursor
    A->>A: match this allergen against each food
    A->>D: FoodAllergen bulkWrite (delete old rows, insert matches)
    A->>D: Allergen.updateOne moves rematchCursor
  end
  A->>D: CuratorProfile adds 1 to editsCount, sets lastEditAt
  A-->>B: 200 when done, 202 when foods are left
  opt 202
    B->>A: POST /api/curate/allergens/:id/rematch (Continue re-match)
    A-->>B: 200 or 202
  end
  opt unmatched queue on /curate/unmatched
    B->>A: GET /api/curate/unmatched (IngredientToken, most seen first)
    K->>B: maps a phrase to Soy
    B->>A: PUT /api/curate/unmatched/:token (action map)
    A->>D: Allergen adds the phrase to synonyms, then the same re-match
    A->>D: IngredientToken status mapped, reviewedBy, reviewedAt
    A->>D: CuratorProfile editsCount
    A-->>B: 200 or 202
  end
```

Code: `apps/web/app/curate/allergens/allergen-editor.tsx`, `apps/web/app/curate/rematch.tsx`,
`apps/web/app/curate/unmatched/unmatched-queue.tsx`, `apps/api/src/routes/{allergens,curate}.ts`,
`apps/api/src/services/{dictionary,unmatched}.ts`

### 9. An Admin grants a role

The page re-reads the account just before saving and stops if its roles changed since the page loaded.
The page sends the whole new role set, and the server writes it only if the roles are still the ones it
read in the same request, else 409 `roles_changed`. A change another Admin makes between the page's re-read and the
server's own read in the PUT request is not caught. The granted user's next request picks up the new role.

```mermaid
sequenceDiagram
  autonumber
  actor Ad as Admin
  participant B as Browser (admin pages)
  participant A as Express API
  participant D as MongoDB Atlas

  Ad->>B: opens /admin/users/some_user, presses Grant Curator
  B->>A: GET /api/auth/me
  B->>A: GET /api/admin/users/some_user
  B->>B: stop if the account or its roles changed since the page loaded
  B->>A: PUT /api/admin/users/some_user/roles (the whole new set: member, curator)
  A->>A: requireAuth, requireRole admin (403), RoleUpdateInput.parse
  A->>D: User.findOne by username, 404 if missing
  A->>A: removing your own admin answers 409 cannot_revoke_own_admin
  A->>A: removing the last usable admin answers 409 last_admin
  A->>D: User.updateOne only if roles still equal the ones read above, else 409 roles_changed
  A->>D: CuratorProfile upsert for the new role
  A->>D: the acting Admin's AdminProfile adds to grantsCount, sets lastAuditAt
  A->>D: userDetail: which profiles exist
  A-->>B: 200 AdminUserDetail
  B-->>Ad: Curator granted
  Note over A,D: the user's next request reads<br/>the new roles in loadUser
```

Code: `apps/web/app/admin/users/[username]/user-detail.tsx`, `apps/web/app/lib/admin.ts`,
`apps/api/src/routes/admin.ts`, `apps/api/src/services/{roles,admin}.ts`
