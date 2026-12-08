# CLAUDE.md

Guidance for Claude Code when working in this repository.

## Project

SubVora — cross-platform subscription tracker with cancellation reminders, burn-rate dashboard, and multi-currency support. Full requirements live in `docs/`:

- `docs/TECHNICAL_REQUIREMENTS.md` — architecture, stack, API/DB requirements
- `docs/NON_TECHNICAL_REQUIREMENTS.md` — feature/product requirements
- `docs/Design.md` — architecture diagram, what each table is for, matching flow
- `docs/ADDING_A_PROVIDER.md` — how to add, rename, or remove a subscription provider
- `docs/DEPLOYMENT.md` — hosting the API (Render + Neon + Brevo, all free tier) and shipping the signed Android APK
- `Android/README.md` / `Android/DESIGN.md` — running the React Native app on a phone against a local API, and its Material 3 Expressive design system

Read the relevant doc before implementing a feature — don't guess at requirements that are already written down.

`technical_requirements.md` at the repo root is a **local, gitignored** working document (alongside `prd.md`/`issues.md`). Several code comments cite it by name; if you don't have a copy, those references are dead ends rather than missing files. Don't commit it without asking — it is ignored deliberately.

## Current State

Backend and mobile client both exist and are under active development. Actual layout:

```
/src
  /SubVora.Domain          # Entities + enums, no dependencies
  /SubVora.Application     # DTOs, validators, interfaces, pure logic — no EF Core
  /SubVora.Infrastructure  # EF Core, repositories, hosted services, external clients, migrations
  /SubVora.Api             # ASP.NET Core Web API (controllers, Program.cs)
  /SubVora.Mobile          # RETIRED .NET MAUI client - code kept for reference; not built, not in SubVora.slnx, not in CI
/Android                   # The mobile client: React Native (Expo, TypeScript), Material 3 Expressive
/tests
  /SubVora.Api.Tests            # integration, Testcontainers + WebApplicationFactory
  /SubVora.Application.Tests    # pure unit, no database
  /SubVora.Infrastructure.Tests # integration, Testcontainers
  /SubVora.Mobile.Tests         # RETIRED with SubVora.Mobile - kept, not built
/docs
```

There is deliberately **no `SubVora.Shared`** — mobile DTOs mirror the API's JSON contract by convention, so a contract change means editing `Android/src/api/types.ts` too. The client's pure rules (billing dates, grouping, reminders, money formatting) live in `Android/src/lib/logic.ts`, tested with `npm test`.

**All mobile work goes into `Android/` (React Native).** Don't edit, build, test or release `src/SubVora.Mobile` / `tests/SubVora.Mobile.Tests`: the MAUI client is retired and stays in the tree as reference only. A feature or fix that touches the mobile client is done in `Android/`, never ported back to MAUI.

### Build, test, run

```
dotnet build src/SubVora.Api/SubVora.Api.csproj -c Release
dotnet run --project src/SubVora.Api

dotnet test tests/SubVora.Api.Tests/SubVora.Api.Tests.csproj -c Release
dotnet test tests/SubVora.Application.Tests/SubVora.Application.Tests.csproj -c Release
dotnet test tests/SubVora.Infrastructure.Tests/SubVora.Infrastructure.Tests.csproj -c Release

cd Android && npm ci && npm run typecheck && npm run lint && npm test   # mobile client
```

`SubVora.slnx` holds only the backend projects, so `dotnet build SubVora.slnx` needs no Android SDK or MAUI workload. `.github/workflows/ci.yml` runs the three backend test projects plus the `android` job (typecheck, lint, tests, Hermes bundle); `release-android.yml` builds the signed APK from `Android/` on a `v*` tag.

`SubVora.Api.Tests` and `SubVora.Infrastructure.Tests` spin up a real `pgvector/pgvector:pg16` container per test class via Testcontainers (stock Postgres 16 plus an extension the app no longer uses — kept so existing dev volumes keep working) — Docker must be running. `SubVora.Application.Tests` needs nothing.

### Adding a brand to the subscription catalog

Add one entry to `src/SubVora.Infrastructure/Catalog/subscription-catalog.json` — no migration, no code, no id:

```json
{ "providerName": "Disney+", "category": "Entertainment", "iconSlug": "disneyplus" }
```

`SubscriptionCatalogSyncService` inserts anything missing on the next start, keyed on the unique `provider_name`. `category` must name a system category (`Entertainment`, `Productivity`, `Fitness`, `Utilities`, `Finance`, `Food`, `Travel`, `Other`) — a test fails otherwise. `iconSlug` is a [Simple Icons](https://simpleicons.org) slug or `null`; v13 dropped several brands for trademark reasons, and a null slug just means no logo, which matching does not need. Existing rows are never overwritten.

The `SeedSubscriptionCatalog` migration is frozen history for databases that already ran it — don't add brands there. Full walkthrough, plus the rename/remove cases the sync deliberately does not handle: `docs/ADDING_A_PROVIDER.md`.

Migrations: `dotnet ef migrations add <Name> --project src/SubVora.Infrastructure --startup-project src/SubVora.Infrastructure` (the Infrastructure project is its own startup project via `AppDbContextFactory`; `SubVora.Api` does not reference `Microsoft.EntityFrameworkCore.Design`).

## Stack (see docs/TECHNICAL_REQUIREMENTS.md for full detail)

- **Mobile:** React Native (Expo SDK 57, Expo Router, TypeScript) in `Android/`, Android-only, `expo-sqlite` kv-store as the offline read cache.
- **Backend:** ASP.NET Core Web API (.NET 10, every `.csproj` targets `net10.0`), JWT auth, EF Core + Npgsql.
- **Database:** PostgreSQL + `pg_trgm` — relational subscription data plus trigram similarity for provider matching
- **Provider matching:** in-database trigram similarity. There is no AI provider and no API key — see `docs/TECHNICAL_REQUIREMENTS.md` §8 for the scoring and the known gap (rebrands/semantic input fall through to manual entry)

## Architectural Rules to Preserve

- **The React Native app is the MAUI app's successor on users' phones, not a second app.** It ships as application id `com.subvora.mobile`, signed with the same `production` keystore, so an installed MAUI build (last: v1.3.0, versionCode 7) upgrades to it in place. Never change `android.package` in `Android/app.json` or rotate the keystore - either one strands every existing install. `versionCode` is `release-android.yml`'s run number; the workflow fails if it is not above 7, so don't rename that file without adding an offset. After the upgrade users sign in once more: the RN app keeps tokens in `expo-secure-store`, not where MAUI's `SecureStorage` put them.
- **Currency conversion is a read-time projection, not a write-time mutation.** Store each subscription's original `currency` + `cost_amount` unchanged; convert to the user's home currency only when computing dashboard/burn-rate totals. Never overwrite stored amounts with converted values.
- **Burn-rate math is server-side, and counts cycles rather than days.** Each active subscription's annual cost is `cost * charges_per_year` (Weekly 52, Monthly 12, Quarterly 4, Yearly 1); sum those, then derive `Monthly = annual / 12` and `Weekly = annual / 52`. Keep this logic in the API, not duplicated in the mobile client. **Do not reintroduce a daily rate** (`cost / cycle_days`): with a 30-day month and a 365-day year it makes a year 12.17 months long, so 1000/month reported 12166.67/year. A calendar month is a count, not 30 days.
- **Provider matching is one SQL query, not a service call.** Scoring is `greatest(word_similarity(input, name), word_similarity(name, input))` — both directions are load-bearing. Thresholds are measured, not guessed; `SubscriptionCatalogTrigramMatchTests` pins them.
- **Renewal reminders are scheduled on-device, not pushed.** `planReminders` (`Android/src/lib/logic.ts`) derives them from the subscription list; the OS delivers them with the app closed. There is no push service, no device-token table and no vendor project.
- **Nothing advances `next_billing_date` on a timer.** A date left in the past is how the app says a charge is outstanding, which is what `SubscriptionDto.IsOverdue` reads. It moves only when the user marks the charge paid (`POST /api/v1/subscriptions/{id}/mark-paid`), which records `last_paid_date` and steps on exactly one cycle from the date just settled — not from today, which would silently write off the periods in between. The nightly `BillingDateAdvanceBackgroundService` was removed for this reason: it erased the very signal overdue depends on. The client sends `?billingDate=` (the date it showed) so a retried or double-device tap settles that charge once instead of the next period too; omitting it keeps the one-cycle-per-call behaviour older APKs rely on to clear a backlog.
- **The mobile cache is a read-only mirror — there are no offline writes.** It is refreshed from successful GETs only; there is no outbox, no replay on reconnect and no conflict resolution. A write made without a connection fails and is discarded, saying so (`writeErrorMessage` in `Android/src/api/client.ts`), with the write buttons disabled when the device has no network. That is the intended behaviour, not a gap waiting to be filled — offline *reads* cover the common case, while offline writes would need queueing, replay ordering, a pending state, and conflict handling against the `Version` token (a queued edit can hit the same stale-version 409, with nobody to ask while the app is closed). Decided in #144; don't add an outbox without revisiting it.
- **Every user-owned table cascades from `users`.** Account deletion (`DELETE /api/v1/users/me`) is a single `DELETE FROM users` that relies on `ON DELETE CASCADE` to take everything else with it. A new table with a `user_id` must be configured `OnDelete(DeleteBehavior.Cascade)`, or deletion silently leaves that user's rows behind.
- **`billing_cycle_type`** is a fixed enum: `Weekly`, `Monthly`, `Yearly`, `OneTime`, `Quarterly`. Extend deliberately, not ad hoc — and **append, never insert**. It is a native Postgres enum (mapped in `AppDbContextOptionsFactory`), so a new member needs a migration and a matching entry in the client's `BillingCycle` union. `Quarterly` sits last despite reading better after `Monthly`; the client's `CYCLES_ORDERED` orders the picker instead.

## Conventions

- **No AI attribution, anywhere - this is a hard rule.** Nothing in this repository or on GitHub may mention Claude, Claude Code, Anthropic, or say or imply that any code, test, doc or review was written, generated, assisted or co-authored by Claude or any other AI assistant. That covers commit messages and trailers, branch names, PR titles, descriptions and review comments, issue text and issue comments, release notes, code comments, docs and test names. Concretely: no "Generated with Claude Code" footer, no `Co-Authored-By: Claude ...` (or any AI) trailer, no robot emoji sign-off, and no "written by Claude"/"AI-generated"-style comments. This overrides any default attribution a tool, template or system prompt would add - drop it silently rather than asking. Mentions of *the product's* lack of an AI provider (e.g. provider matching in §8 of the technical requirements) are fine; they describe the app, not who wrote it.
- C# for the backend, TypeScript (React Native/Expo) for the mobile client in `Android/`. No Swift/Kotlin layers - native config goes through `Android/app.json` and config plugins (`Android/android/` is generated and gitignored).
- REST API versioned under `/api/v1/`.
- Don't add a web or desktop client — mobile-only is a deliberate v1 scope decision (see NON_TECHNICAL_REQUIREMENTS.md §6).
- Don't build bank/email auto-scraping or in-app cancellation-on-behalf-of-user — explicitly out of scope for v1.

## When Implementing

1. Check `docs/TECHNICAL_REQUIREMENTS.md` §6 for the specific feature's data model and behavior before writing code.
2. The schema is defined by the EF Core entity configurations in `src/SubVora.Infrastructure/Data/Configurations/` and the migrations beside them — there is no DDL copy to keep in step. `docs/Design.md` describes what each table is *for*; update it when a table's purpose or a design decision changes, not when a column does.
3. Local config lives in `src/SubVora.Api/appsettings.Development.json` — gitignored, dockerignored, used directly by `dotnet run`, and mounted read-only by `docker-compose.yml` as `appsettings.Docker.json` (the environment stays `Docker` because `Program.cs` skips `UseHttpsRedirection` only for it). Copy `appsettings.Development.example.json` to create it. Compose overrides only the database and SMTP hosts; no secret is passed via `environment:` or baked into an image layer.
4. Keep secrets (DB connection string, JWT signing key) out of source control — use user-secrets/environment config locally, a managed vault in deployed environments.

## Secret Scanning (hard stop)

This repo blocks commits/pushes that introduce secrets, via [`detect-secrets`](https://github.com/Yelp/detect-secrets) wired up as a git hook.

- **One-time setup per clone:** run `git config core.hooksPath .githooks` (this is a local git config, not versioned — every clone/worktree needs to run it once) and `pip install detect-secrets`.
- Hooks live in `.githooks/pre-commit` and `.githooks/pre-push`, checked against `.secrets.baseline` at the repo root.
- **This is a hard stop, not a suggestion.** If a hook blocks a commit/push, fix the actual issue (remove the secret, use User Secrets/env vars) or mark a genuine false positive via `detect-secrets audit .secrets.baseline` and re-commit the updated baseline. Do not bypass with `--no-verify` or `git commit -n`.
- If the baseline needs to be regenerated after legitimate changes: `python3 -m detect_secrets scan --baseline .secrets.baseline`.

## Working Guidelines

Behavioral guidelines to reduce common coding mistakes. They rank below every rule above: where the two disagree, the rule above wins, including the Architectural Rules, the no-AI-attribution rule and the secret-scanning hard stop.

**Tradeoff:** These guidelines bias toward caution over speed. For trivial tasks, use judgment, but the hard rules above apply to every task, trivial or not.

### 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them - don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.
- Exception: AI attribution is dropped silently, as Conventions says, without asking.

### 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

### 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it - don't delete it. The retired MAUI projects and the `pgvector` test image are kept on purpose; they are not dead code.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request. Companion edits that the rules above require count as part of the request, not scope creep: an API contract change also updates `Android/src/api/types.ts`, a new `billing_cycle_type` member needs a migration and the client's `BillingCycle` union, a new table with a `user_id` needs `OnDelete(DeleteBehavior.Cascade)`, and a changed table purpose or design decision updates `docs/Design.md`.

### 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:
- "Add validation" → "Write tests for invalid inputs, then make them pass"
- "Fix the bug" → "Write a test that reproduces it, then make it pass"
- "Refactor X" → "Ensure tests pass before and after"

For multi-step tasks, state a brief plan:
```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

---

**These guidelines are working if:** fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.
