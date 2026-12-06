# healthEat data model (UML class diagram)

This class diagram covers the user and domain models in `apps/api/src/models/` and their join
collections. It leaves out five supporting collections with no relationships of their own:
LoginAttempt (failed-login counters), SearchCache (cached USDA search pages), PublicFeedSnapshot (the
anonymous Home feed), VisionDailyTotal (the app-wide daily photo-call cap) and DictionarySeed (which
seed allergens were written). The repository wiki page
[Design](https://github.com/song856854132/healthEat/wiki/Design) shows the same diagram, as the course
rubric asks. This file is its source: when a model changes, update this file and copy it to the wiki.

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
