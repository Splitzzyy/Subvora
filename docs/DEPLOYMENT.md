# Deployment

How to put SubVora in front of real users on free infrastructure. This is a one-time provisioning
runbook plus the per-release loop; the ordering in [First deploy](#first-deploy) is load-bearing.

Already live and just shipping a new version? Skip to [Cutting a release](#cutting-a-release).

Scope: **Android only.** iOS has no free distribution path — the Apple Developer Program is $99/yr
and free provisioning only sideloads to a device you own, for seven days at a time. Nothing in the
repo is iOS-specific enough to block adding it later.

## What runs where

| Piece | Host | Free allowance |
|---|---|---|
| API (container) | Render, Docker web service | 750 instance-hours/month, 512 MB, 0.1 CPU, HTTPS on `*.onrender.com` |
| PostgreSQL 16 | Neon | 0.5 GB storage, scale-to-zero compute |
| Outbound SMTP | Brevo relay | 300 emails/day |
| Exchange rates | open.er-api.com (ExchangeRate-API open access) | no key, no account — already hardcoded in `Program.cs`; terms ask for attribution |
| Android APK + AAB | GitHub Releases | unlimited |
| Landing page, privacy policy, account deletion page | GitHub Pages (`site/`, `.github/workflows/pages.yml`) | unlimited for a public repo |
| Website visit counts | Cloudflare Web Analytics (JS snippet in each `site/` page) | free, cookie-free |
| Keep-warm ping | cron-job.org | 5-minute interval |
| Traces and metrics (optional) | Middleware.io, over OTLP | free tier |

No container registry: Render builds the image from the repo. No push service, no object storage,
no cache — see the architectural rules in [CLAUDE.md](../CLAUDE.md).

**Costs nothing recurring.** Deliberately excluded: Apple Developer Program, custom domain.
Google Play Console is a $25 one-time fee.

## Prerequisites

- Accounts on [Render](https://render.com), [Neon](https://neon.tech), [Brevo](https://brevo.com).
  None require a payment method.
- `keytool` (ships with any JDK) to generate the signing keystore.
- Admin on the GitHub repo, to add secrets and a `production` environment.

## First deploy

### 1. Create the database

Create a Neon project on **Postgres 16**. Copy the **direct** connection host — the one *without*
`-pooler` in it. Two reasons: `AppDbContextOptionsFactory` maps two Postgres enums at connection
open, which is fussy through PgBouncer, and a single free API instance has no need for external
pooling anyway.

Neon is the pick because the migration history needs **both** extensions. `pg_trgm` is what provider
matching runs on today; `vector` was created by `AddSubscriptionCatalog` and dropped again by
`ReplaceCatalogEmbeddingWithTrigram`, so applying the full history from scratch still executes
`CREATE EXTENSION vector` even though the running app never touches it. A provider that blocks
`vector` fails the migration partway.

Assemble the connection string in Npgsql's format — Neon's dashboard hands you a `postgresql://`
URL, which Npgsql does not accept:

```
Host=ep-xxx-xxx.region.aws.neon.tech;Database=neondb;Username=...;Password=...;SSL Mode=VerifyFull
```

`VerifyFull` works as-is: Neon's certificate chains to a public CA, so no
`Trust Server Certificate=true` and no bundled root cert are needed.

### 2. Migrate, before the API ever boots

Add the connection string as a secret named `PROD_DB_CONNECTION_STRING` under a GitHub environment
called `production`, then run the **Database Migration (Production)** workflow
(`.github/workflows/db-migrate.yml`) from the Actions tab. It builds a self-contained EF migration
bundle and applies it.

Do this *first*, by hand, for the **first** deploy only — there is no previous release to sequence
against yet. From then on the same workflow runs automatically on every push to `main`; see
[Per-release](#per-release) below.

In the `Production` environment the API does not migrate on startup — that is deliberate, and
migrations stay an explicit deploy step. Two reasons worth keeping: it keeps DDL rights out of the
credential the API itself runs with, and it keeps a slow migration from colliding with Render's
health-check timeout mid-DDL, which would leave a partially applied schema.

`SubscriptionCatalogSyncService` runs at boot regardless, and against an unmigrated database it
logs the failure and swallows it, with no retry until the next restart. The visible symptom is an
empty provider catalog and no brand matching, which is confusing to diagnose after the fact.

### 3. Set up email

Sign up for Brevo, verify a sender address (a plain Gmail address is fine — no domain required),
and create an **SMTP key**. The credentials are the Brevo *login email* as username and the SMTP
key as password; the account password will not authenticate.

Email carries password-reset codes, the welcome message a new account gets, and the notice sent to
the owner of an address someone tried to re-register. A misconfiguration here does not stop the API
from starting — `SmtpEmailSender` reads its config at send time and throws only then.

That makes an unconfigured mailer easy to miss, because *nothing* in any HTTP response changes: every
send is queued and fire-and-forget by design, precisely so response times cannot reveal which
addresses have accounts. Two things make it visible instead:

- `EmailDispatchBackgroundService` logs `SMTP is not configured (...) - no email will be delivered`
  once at boot when `Smtp__Host` or `Smtp__FromAddress` is unset. Check the Render log after a deploy.
- A send that fails later logs `Could not deliver an email ({Subject})` at warning level.

**Use port 2525, not 587.** Render's free instances block outbound SMTP on ports 25, 465 and 587,
so a send on 587 times out and shows up only as that warning. Brevo's relay accepts STARTTLS on
2525; `render.yaml` sets it, but an existing service keeps whatever `Smtp__Port` its dashboard
has, so change it there too (Environment → `Smtp__Port` = `2525` → save, which redeploys).

If neither line appears and mail still does not arrive, the send reached Brevo and the problem is
there: an unverified `Smtp__FromAddress`, the account password used instead of the SMTP key, or the
300/day free-tier cap. Brevo's activity log distinguishes these.

### 4. Deploy the API

Point Render at the repo and let it pick up [`render.yaml`](../render.yaml) as a Blueprint. It will
prompt for the five values marked `sync: false`:

| Variable | Value |
|---|---|
| `ConnectionStrings__Default` | the Npgsql string from step 1 |
| `Jwt__Secret` | `openssl rand -base64 48` — **must be ≥32 UTF-8 bytes** or startup throws |
| `Smtp__Username` | Brevo login email |
| `Smtp__Password` | Brevo SMTP key |
| `Smtp__FromAddress` | the verified sender address |

The first build is a cold Docker build and takes roughly ten minutes.

`render.yaml` sets `autoDeploy: false`, so Render will *not* redeploy on push by itself — the
migration workflow triggers it instead, after the schema is in place. Create a **Deploy Hook** for
the service (Render dashboard → the service → Settings → Deploy Hook), and add the URL as a secret
named `RENDER_DEPLOY_HOOK_URL` in the `production` GitHub environment. The URL embeds its own key,
which is why it is a secret rather than a plain setting.

If you deploy somewhere other than Render, the service name in `render.yaml` and the client's default
`API_BASE_URL` in `Android/src/api/client.ts` both have to change — and the second one means cutting a
new APK (see [Cutting a release](#cutting-a-release)).

### 5. Keep it warm

Add a cron-job.org job that GETs `https://subvora-api.onrender.com/health/live` every 5 minutes.
Free Render services sleep after 15 minutes of no inbound traffic, and waking a .NET container takes
~40–60s — long enough that the app looks broken.

**`/health/live`, not `/health`.** The latter probes Postgres, so pinging it every five minutes
would hold Neon's compute awake around the clock and burn the free compute-hour allowance.
`/health/live` is registered with `Predicate = _ => false`, meaning no check runs at all — it proves
the process is serving and touches nothing.

**And not the root path either**, which is what this doc used to recommend. Root 404s, and while a
404 does count as inbound traffic for Render's purposes, cron-job.org counts it as a *failed*
execution: it emails a failure alert every five minutes and disables jobs that keep failing. A
keep-warm ping that quietly switches itself off is worse than none — the app returns to 40–60s cold
starts with nothing to say so. `/health/live` answers 200, so failure notifications become a real
uptime signal instead of noise worth muting.

The same reasoning is why `render.yaml` sets `healthCheckPath: /health/live` rather than `/health`.
Render polls that path continuously for the life of the service — far more often than this cron job
— so pointing it at the database-probing endpoint defeated the care taken here. There are three:

| Path | Probes the database | Use |
|---|---|---|
| `/health/live` | no | Render's health check; the keep-warm ping; anything polling on a schedule |
| `/health/ready` | yes | deploy verification, manual checks |
| `/health` | yes | unchanged alias for `/health/ready`, kept so existing checks keep working |

At a 5-minute interval the service never sleeps, consuming ~730 of the 750 free instance-hours per
month. That budget covers exactly one always-on service.

### 6. Create the signing keystore

```
keytool -genkeypair -v -keystore subvora-release.keystore -alias subvora \
  -keyalg RSA -keysize 2048 -validity 10000
```

**Back this file up somewhere durable, outside the repo.** Android identifies an app by its signing
key: lose the keystore and you can never ship an upgrade to an already-installed app — users have
to uninstall and lose their local cache. `.gitignore` blocks `*.keystore`/`*.jks` because
`detect-secrets` does not inspect binaries and would not catch it.

Then add four secrets to the `production` GitHub environment:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 subvora-release.keystore` |
| `ANDROID_KEYSTORE_PASSWORD` | store password from `keytool` |
| `ANDROID_KEY_ALIAS` | `subvora` |
| `ANDROID_KEY_PASSWORD` | key password from `keytool` |

### 7. Traces and metrics (optional)

The API exports OpenTelemetry traces and metrics over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is
set, and does nothing otherwise. Middleware.io is the backend in use; any OTLP receiver works with
the same three variables. Middleware's own .NET setup (the `MW.APM` package, or its host agent)
is deliberately not used: there is nowhere to run an agent on Render's free tier, and `MW.APM`
wants the API key in `appsettings.json` and adds its own console logger beside Serilog.

In Middleware, open the .NET installation page and take the `TargetURL` and `ApiKey` it shows.
Then set, on the Render service (Environment):

| Variable | Value |
|---|---|
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | the `TargetURL`, e.g. `https://<uid>.middleware.io:443` |
| `OTEL_EXPORTER_OTLP_HEADERS` | `authorization=<ApiKey>` |

Traces appear under the service name `subvora-api`, with one span per database query underneath
each request. `/health/*` requests are not traced - Render's health check alone would bury
everything else.

Every request span also carries:

| Attribute | Source | Use |
|---|---|---|
| `enduser.id` | the account id from the access token | pull up one user's requests when they report a problem; matches `UserId` in the request log |
| `error.type` | the exception's type name, on a 500 | which failure it was, without opening the log |
| `service.version` | the first 7 characters of `RENDER_GIT_COMMIT` | tie a regression to the deploy that caused it |
| `deployment.environment.name` | `ASPNETCORE_ENVIRONMENT` | keep a staging service apart from production |

The trace id is the bridge to everything else: Render's log lines carry it as `@tr`, and a 500's
body returns it as `traceId`. Search either in the other tool to find the matching record.

Never the email address: it is personal data the log masks, and `site/privacy.html` tells users
Middleware does not receive it. Anything new sent there has to keep that promise, or update the page.

**Logs are not exported**, on purpose. `EmailMaskingFormatter` masks addresses only in the console
sink; an OTLP log exporter would send raw messages and exception text. For the same reason
exceptions are not recorded on spans - a 500 still shows as a failed span, and the detail is in
Render's log. Exporting logs needs that masking moved in front of the exporter first.

## Per-release

Pushing to `main` is the whole API release process. `.github/workflows/db-migrate.yml` runs on the
push, applies any pending migrations, and only then calls Render's deploy hook.

The ordering is the point. A migration that fails takes the workflow down with it, the hook never
fires, and the previous release carries on against the schema it was built for — the cost of a bad
migration is a red check mark rather than an outage. Nothing deploys ahead of its schema, and there
is no step anyone has to remember.

Two things this does *not* protect against:

- **Code and schema still land seconds apart.** A migration that breaks the *currently running*
  release — dropping or renaming a column it still reads — causes errors in that window. Use
  expand-contract: add the new column, ship code that writes both, drop the old one a release
  later.
- **Nothing rolls the schema back.** Reverting a bad deploy reverts the code; the migration stays
  applied. That is usually what you want, and it is another reason expand-contract matters.

`MigrationDriftTests` fails CI if an entity configuration changed without a migration to match, so
the pending-migration set is always what the model actually needs.

To re-run a migration without a code change — or for the first deploy, before there is a release to
sequence against — run the workflow by hand from the Actions tab. `workflow_dispatch` skips the
deploy-hook step.

## Cutting a release

**Always tag from `main`, after pulling.**

```
git checkout main
git pull
git tag v2.0.0
git push origin v2.0.0
```

`.github/workflows/release-android.yml` builds the React Native app in `Android/` into a signed APK
and AAB (arm64 + armv7, JS bundle embedded) and attaches both to a GitHub Release. The APK is for
sideloading; the AAB is what you upload to Google Play. The retired MAUI client in
`src/SubVora.Mobile` is not built or released any more.

### Upgrading from the MAUI app

v2.0.0 is the first React Native release. It keeps the MAUI app's identity on purpose, so an installed
MAUI build (v1.x) upgrades in place instead of leaving users with two apps:

| Must match the MAUI releases | Where it is set |
|---|---|
| Application id `com.subvora.mobile` | `android.package` in `Android/app.json` |
| Signing key | the same four `ANDROID_KEY*` secrets in the `production` environment |
| `versionCode` above 7 (v1.3.0) | `release-android.yml` run number; the workflow refuses to build otherwise |

What users notice: the app is new, and they **sign in once** (tokens moved from MAUI's `SecureStorage`
to `expo-secure-store`). Their data is on the server, so nothing is lost. The offline cache rebuilds
on the first load, and reminders are rescheduled once the subscription list loads.
Users download it and sideload; `adb install -r <apk>` for a device on your desk.

### Google Play

Upload the release's `.aab` in Play Console by hand. Two settings matter and cannot be undone:

- **App signing key: upload your own.** On the first release choose *Use a different key → Upload
  private key from Java keystore* and export the `production` keystore with the PEPK tool Play
  offers. A Google-generated key would sign Play builds differently from the GitHub APK, and Android
  refuses an update across signatures, so sideloaded users could only switch by uninstalling.
- **Package name `com.subvora.mobile`**, same rule as above.

The listing's privacy policy and account deletion URLs are the pages in `site/`, published by
`.github/workflows/pages.yml` to `https://splitzzyy.github.io/Subvora/privacy.html` and
`https://splitzzyy.github.io/Subvora/delete-account.html` (one-time: repo Settings → Pages → Source:
GitHub Actions). Deletion requests by email are handled by hand: delete the user row and reply.

### Tag from `main` or you will have to start over

A tag-triggered run uses **the workflow file from the tagged commit**, not from `main`. Tag a
feature branch and you bake in that branch's copy of `release-android.yml` — and no amount of
merging afterwards changes it. `gh run rerun` re-runs the same old file, so a workflow fix made
after tagging cannot reach the run that needs it.

The only way out is to delete the tag and re-create it on the right commit:

```
gh release delete v1.0.0 --yes --cleanup-tag   # omit if no release was created
git push origin :refs/tags/v1.0.0              # if the tag outlived the release
git tag -d v1.0.0
git checkout main && git pull
git tag v1.0.0 && git push origin v1.0.0
```

Cheap while nothing has been downloaded, and permanent once it has: re-pointing a tag people
already fetched rewrites history under them. Retag early or ship the fix as the next version.

A tag on an unmerged commit is also an orphan — squash-merging the branch does not put that commit
into `main`, so the tag ends up referencing something outside the repo's history, and
`--generate-notes` has nothing sensible to diff against.

### If the build fails

`Verify signing secrets` runs before the build and names the offending secret, so a bad keystore
secret fails in seconds rather than after the multi-minute Gradle build.

| Message | Cause |
|---|---|
| `Alias <***> does not exist` | `ANDROID_KEY_ALIAS` is not the alias in the keystore |
| `keystore password was incorrect` | `ANDROID_KEYSTORE_PASSWORD` is wrong |
| `contains whitespace` | a secret set by piping into `gh secret set` kept the pipeline's trailing newline — re-set it through the interactive prompt, which trims |
| `is empty` | the secret was never set, or set on the repo instead of the `production` environment |

The keystore is PKCS12 (keytool's default since JDK 9), which has **no separate key password** —
`ANDROID_KEY_PASSWORD` must equal `ANDROID_KEYSTORE_PASSWORD`.

If the Gradle build fails, its own output in the job log names the failing task; re-run it locally
with `cd Android && npx expo prebuild --platform android && cd android && ./gradlew assembleRelease`.

### What the workflow controls deliberately

- **It does not set `EXPO_PUBLIC_API_URL`.** The default in `Android/src/api/client.ts` is the single
  source of truth for which backend a shipped build talks to. It is inlined into the JS bundle at
  build time — a shipped APK cannot be repointed, and moving hosts means a new release.
- **`versionCode` comes from the run number** and `versionName` from the tag (`v1.2.3` → `1.2.3`).
  Android refuses an in-place upgrade unless the version code strictly increases.
- **The tag must match `version` in `Android/app.json`**, or the build fails. Settings shows the
  app.json version, so bump it in a PR before tagging.
- **It re-signs with `apksigner`.** The generated Gradle project signs release builds with the debug
  key; the workflow replaces that signature with the production keystore.

Release builds also have no cleartext-HTTP path: only the debug manifest allows it. That is why the
API must be reachable over HTTPS, which Render's subdomain certificate provides for free.

## Verifying a deploy

```
curl -i https://subvora-api.onrender.com/health     # 200 Healthy -> DB reachable over TLS
curl -i http://subvora-api.onrender.com/health      # one redirect hop to https (301 from the edge)
curl -i https://subvora-api.onrender.com/swagger    # 404 -> dev surface is not public
```

The second one matters, and what it checks is **exactly one hop, no loop** — not a particular status
code. On Render the redirect is a `301` issued by Cloudflare at the edge, which never reaches the
app: the response carries neither `x-render-origin-server: Kestrel` nor `rndr-id`, unlike a real
answer from the container. `UseHttpsRedirection`'s own `307` therefore only shows up outside Render.

A redirect *loop* is the failure this catches. Render terminates TLS and forwards plain HTTP, so
without `UseForwardedHeaders` in `Program.cs` the app sees scheme `http` and redirects to a URL that
arrives as `http` again, forever. If you see that, the middleware is missing or ordered after the
redirect.

Then, against the deployed instance: register, log in, and resolve a known provider. One call
proves the ordering held:

```
POST /api/v1/subscriptions/resolve   { "input": "netflix" }

tier         : AutoFill        <- pg_trgm is live and scoring
providerName : Netflix         <- the catalog sync inserted providers
categoryId   : <non-null>      <- system categories seeded, and the sync resolved one by name
```

`tier: Manual` means the catalog is empty, which means the container booted **before** step 2
finished. `SubscriptionCatalogSyncService` runs at start and retries five times with backoff, for
about 75 seconds in all, so a boot that merely races the migration or Neon waking up recovers on
its own. After that it logs an Error and gives up, and `/health` stays green throughout — the
symptom is silent. If it still says `Manual` a couple of minutes after boot, redeploy from the
Render dashboard (*Manual Deploy → Deploy latest commit*) and check again.

Then add a subscription and load `/api/v1/dashboard/burn-rate` for the same proof end to end.

For email, registering a new address is enough — a fresh account gets a welcome message. Registering
that same address a *second* time then mails the existing owner while returning an identical 202,
which exercises Brevo and the anti-enumeration behaviour at once. Both send exactly one message, so
the mailbox is no more of an oracle than the response is. Check Brevo's activity log if neither
arrives.

On a device, with **no** `adb reverse` mapping active (unlike the local loop in
[Android/README.md](../Android/README.md)): log in, confirm the list populates, then kill
wifi and confirm cached rows still render with the cached-data indicator. Watch
`adb logcat -b crash` throughout.

## Known limits of this setup

These are accepted trade-offs of the free tier, not bugs to fix:

- **Queued emails are not durable.** `QueuedEmailSender` is an in-memory channel drained by
  `EmailDispatchBackgroundService`; a restart mid-queue drops the reset code silently and the user
  has to request another. Render was chosen partly because it does *not* throttle CPU between
  requests — on a scale-to-zero platform like Cloud Run the drain loop stalls and this breaks
  outright rather than occasionally.
- **The nightly FX refresh may not run.** `FxRateRefreshBackgroundService` fires at 01:00 UTC and on
  boot, so a restart pattern can skip it. Harmless: `FxRateService` fetches on cache miss on the
  request path, so rates stay correct either way.
- **512 MB / 0.1 CPU is tight.** Watch Render's logs for OOM restarts under load. The fix is a paid
  instance, not a code change.
- **The auth rate limit is per-IP and shared-NAT-blind.** Ten login attempts per 60 seconds per
  client address, keyed on the forwarded address. Users behind one NAT share a bucket. Token
  refresh has its own, larger bucket (60 per 60 seconds), so a burst of logins from a carrier NAT
  no longer rate-limits everyone's refresh, and the app signs out only when the server rejects the
  token (400/401/403) - never on a 429 or 5xx. Every 429 carries `Retry-After`.
- **Every request also passes a global limit**: 120 per minute per signed-in user, or 600 per
  client address when anonymous (looser, because carrier NAT puts many phones behind one address).
  `/health/ready` and `/health` count, so nobody can hold Neon awake by polling them; `/health/live`
  is exempt, so a drained bucket can never fail Render's health check or the keep-warm ping.
  Bodies over 64 KB are refused with 413. The per-IP keys are only as good as the forwarded
  address: `ForwardLimit = 1` reads the one hop Render's proxy appends, which is right for a
  single proxy (a request with no address at all logs a warning once). **Not yet verified on Render** - hit `/health/live` from two networks and
  check the request log shows two client addresses; if both show the same proxy address, every
  per-IP limit has collapsed into one shared bucket.
- **Per-account row caps**: 500 subscriptions, 100 own categories, 50 payment sources. One account
  cannot fill the shared 0.5 GB database, and every list stays small enough not to paginate.
- **Renewal reminders use inexact alarms.** The app declares no exact-alarm permission (so Play has
  no exact-alarm declaration to fill), and `expo-notifications` falls back to
  `setAndAllowWhileIdle`: a reminder can arrive late while the phone dozes. Fine for a reminder days
  ahead of a charge; don't add `SCHEDULE_EXACT_ALARM`/`USE_EXACT_ALARM` for it - Play reserves those
  for alarm-clock and calendar apps. The notification permissions (`POST_NOTIFICATIONS`,
  `RECEIVE_BOOT_COMPLETED`, `WAKE_LOCK`, `VIBRATE`) stay.
- **Unused permissions are stripped** via `android.blockedPermissions` in `Android/app.json`:
  `SYSTEM_ALERT_WINDOW` and the storage pair (Expo template defaults) and
  `com.google.android.c2dm.permission.RECEIVE` (FCM, pulled in by `expo-notifications`; there is no
  push). Reviewers question permissions an app does not use. Check the list after an Expo upgrade:
  Play Console → App bundle explorer, or `aapt2 dump permissions <apk>`.
- **Account deletion without the app is manual.** Settings → Delete account calls
  `DELETE /api/v1/users/me` with the current password. For Play's User Data policy,
  `site/delete-account.html` lets someone without the app request deletion by email; that request
  is carried out by hand (`DELETE FROM users WHERE email = ...` - the cascade takes the rest) within
  the 7 days the page promises.
