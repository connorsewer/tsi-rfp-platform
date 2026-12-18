# Hosting a shared copy

Status: Railway chosen by Connor on 2026-09-23 (D-019). The laptop setup is unchanged by anything here.

## Why not Vercel yet, and why no new database

The app keeps everything in one SQLite file (`DATABASE_PATH`) and writes uploaded packages, intake files and exports under `./data`. It talks to the db through better-sqlite3, synchronously, in about 440 places.

Vercel functions have no persistent disk: only `/tmp`, per instance, wiped when the instance goes. So on Vercel both the db and the files would have to move out:

- **Database.** Turso (hosted SQLite, keeps the Drizzle schema, migrations and FTS5 search) is the closest fit. Its client is async, so every db call and every function above it becomes async. Postgres (Supabase, Neon) is that rewrite plus a new schema and a replacement for FTS5. Convex replaces the data layer and Drizzle entirely.
- **Files.** Vercel Blob for `data/packages`, `data/intake`, `data/exports`.
- **Plan.** Vercel Hobby is for non-commercial use, so a TSI tool needs Pro. Model calls on the fast tier are allowed up to 600 s (`TIER_TIMEOUT_MS`), which also needs a raised `maxDuration`.

That is a large change to the code being demoed on Friday 2026-09-25. A host with a persistent disk runs the app exactly as it runs on the laptop, and SQLite is plenty for a handful of users. That is the recommendation for sharing with Nikki now. The Vercel path stays open for when this becomes a multi-user product.

## What's in the repo for a hosted copy

| Piece | What it does |
|---|---|
| `SITE_PASSWORD` gate (`src/lib/shell/site-gate.ts`, `src/proxy.ts`) | Browser password prompt on every page when the variable is set. Any username. Off when unset, so the laptop is unaffected. Review links (`/r/<token>`, D-018) stay open because the token is their credential; they show only their own review, and ⌘K search checks the password itself (D-046). |
| `ADMIN_PASSWORD` gate (`src/lib/shell/admin-gate.ts`) | Super-admin edits (People, RFP details, closing or reopening an RFP) ask for this second password once per browser, then stay unlocked for 12 hours. Off when unset. Stands in for a super admin role while sign-in is off. |
| `SIGN_IN` (D-089, `src/lib/auth/accounts.ts`, `src/proxy.ts`) | Off unless set to `on`. On, each person signs in with their People email and a password; the site password is no longer asked. The first visit sets up the first super admin with the admin password (or the site password). Super admins invite everyone else from People. Turn it off again and the site is back to the shared password. |
| `OPERATOR_EMAILS` (G-08, D-183, `src/lib/shell/operator.ts`) | The operator keeps the platform: AI models and provider keys, backups, the page script policy and its reports, CRM write-back, agent key lanes and wake addresses. Comma-separated emails, matched against the signed-in super admin's People email. Unset, every super admin is an operator, as before; set with sign-in off, nobody is, because the demo actor has no email. Settings shows everyone else who keeps those groups, by name. Nothing in the app grants it, so only someone with Railway access can. |
| `CSP` (D-110, `src/lib/shell/csp.ts`) | The page script policy: only scripts carrying the page's nonce run. Unset, browsers report what the policy would block and nothing breaks. `enforce` blocks it; `off` sends no policy. Check the browser console on a few pages before setting `enforce`. |
| `Dockerfile` | Two stages on Node 22 (the official image through `mirror.gcr.io`, which has no Docker Hub pull limit): `npm ci` and `next build` with the compiler toolchain, then a run image without the toolchain or the build cache. It keeps `node_modules` (tsx included), `src`, `scripts` and `drizzle`, so `railway ssh` can run scripts (as node, below). Data lives under `/app/data`; mount a volume there. The app runs as the image's `node` user (uid 1000), not root: `scripts/start-hosted.sh` starts as root only to hand `/app/data` and `.next/cache` to node, then starts again as node, and refuses to start if it can't (G-06b). `PORT` must be 1024 or above. |
| `scripts/start-hosted.sh` | Starts as root only to hand `/app/data` and `.next/cache` to the `node` user, then starts again as node (it refuses to start, with a sentence, if it can't). Refuses to start without `SITE_PASSWORD`. Restores an uploaded snapshot, optionally seeds the UI fixture, then `next start`, all as node. |
| `railway.json`, `/api/health` | Railway waits for `/api/health` (it opens the database, running migrations) before it sends traffic to a new deploy; a failing deploy is marked failed (D-107). A stopping copy gets 30 seconds to finish what it took (`drainingSeconds`, D-387); an open Ask stream can hold it that long, making the gap longer, which the page's 60 seconds of resends cover. |
| `scripts/pack-hosted-data.ts` | On the laptop: packs a consistent copy of the db plus `data/packages` and `data/intake` into `data/hosted-data.tar.gz`. In the copy the spend window starts now, so laptop spend doesn't count against the hosted ceiling. |

The spend ceiling works the same as on the laptop: the gateway refuses OpenAI calls once the hosted db's `ai_runs` total for the week passes `OPENAI_SPEND_CEILING_USD`. The week starts Monday 00:00 on TSI's clock, or when the last restored pack was made if that is later (D-158). The hosted db only sees hosted spend.

## Railway setup (about 15 minutes, Connor)

1. Sign up at railway.com with GitHub. The Hobby plan is $5 a month and includes $5 of usage.
2. **New Project → Deploy from GitHub repo →** `connorsewer/tsi-rfp-platform`. Railway finds the `Dockerfile`.
3. Service **Settings → Source → Branch**: `main` (the `production` branch once the staging setup below is done, D-104).
4. Right-click the service → **Attach volume**, mount path `/app/data` (or `railway volume add --mount-path /app/data`). The live site's volume is named `rfx-data`; it holds the database and the files.
5. **Variables:**

   | Name | Value |
   |---|---|
   | `SITE_PASSWORD` | a password to give Nikki |
   | `ADMIN_PASSWORD` | a second password for super admins only (Nikki, Connor) |
   | `SIGN_IN` | `on`: each person signs in as themselves (D-089). Live runs with it on |
   | `OPERATOR_EMAILS` | who keeps the platform (G-08, D-183): comma-separated People emails. Only a signed-in super admin on the list changes models, backups, CRM write-back, agent key lanes and wake addresses, or another operator's account. Unset, every super admin does, as before. Set with sign-in off, nobody does. |
   | `CSP` | `enforce` (D-110). Live runs with it enforced. Unset, the policy only reports what it would block; `off` sends none |
   | `OPENAI_API_KEY` | the OpenAI key (a separate key for the hosted copy makes its spend easy to see) |
   | `AI_DEFAULT_PROVIDER` | `openai` |
   | `OPENAI_SPEND_CEILING_USD` | leave unset: the ceiling is $20 a week for each writer or super admin (D-178). A number here overrides it |
   | `TYPESAFE_API_KEY` | required on a hosted copy: without it reads show "Not checked" (D-159). The LLM judge stands in only off Railway or with `JUDGE_FALLBACK=on` |
   | `SEED_FIXTURE_ON_EMPTY` | `1` only if starting from the fixture (below) |
   | `CRM_CLIENT_ID`, `CRM_CLIENT_SECRET`, `CRM_REFRESH_TOKEN` | the CRM connection (D-136): a Zoho Self Client and a refresh token minted with exactly these scopes: `ZohoCRM.modules.ALL,ZohoCRM.settings.fields.READ,ZohoCRM.users.READ,ZohoCRM.org.READ` (records, notes and search in every module the app reads or writes; the RFP module's fields; CRM users for Owner and Proposal Lead; the org name for Test connection). A token missing one fails with OAUTH_SCOPE_MISMATCH: mint a new one and replace `CRM_REFRESH_TOKEN`. Without the three keys Settings › CRM offers only the Excel import |
   | `CRM_SYNC` | `off` stops the five-minute CRM sync; Sync now still works |
   | `CRM_WRITE` | `off` stops the sync writing app-owned fields back to the CRM (D-139); the Write button still works. Writing needs the token scopes above |
   | `SMTP_URL` | the mail relay the app sends through (D-142), e.g. `smtp://user:password@smtp.office365.com:587` or `smtps://apikey:KEY@smtp.sendgrid.net:465`, the password URL-encoded. Without it nothing is emailed and every link is shown to copy |
   | `EMAIL_FROM` | the sender people see, e.g. `Signet <rfx@tsico.com>`; the relay must be allowed to send as it |
   | `APP_URL` | optional; the site address emailed links open at. Defaults to the Railway domain |
   | `EMAIL` | `off` stops every email whatever Settings › System › Email says |
   | `SAM_API_KEY` | the portal watch's SAM.gov reads (D-143): a free public API key from a SAM.gov account (Account Details › Public API Key). A key from an account with a role in TSI's entity registration gets 1,000 calls a day; the watch uses a few. Without it the watch reads CanadaBuys and the NYC City Record only |
   | `PORTAL_WATCH` | `off` stops the morning portal watch; Read the portals now still works |
   | `RETENTION` | `off` stops the nightly purge of old records (G-11a, D-185), which runs after 4 a.m. Central and removes a category only once its value is approved on /policy |
   | `ERROR_TRACKER_DSN` | optional (G-14b): a Sentry or GlitchTip project's DSN. Each logged error, from the server or a signed-in page, goes there as well as to the log, at most 30 a minute (10 of them from pages). Use an `https://` DSN. Only the server reads it; it never reaches a browser. Without it errors are in the log only |
   | `LOG_FORMAT` | `text` for readable log lines instead of one JSON object each; leave unset on the live site so Railway's log search can filter on fields |

6. **Settings → Networking → Generate Domain.** That URL plus the password is what Nikki gets.

## Data: pick one

Both put TSI RFP content on Railway's servers.

- **Fixture (fast).** Set `SEED_FIXTURE_ON_EMPTY=1` before the first deploy. The site starts with the 3 demo RFPs, Saskatchewan at drafting, and 78 library items (`scripts/seed-ui-fixture.ts`). It seeds only when the volume has no db.
- **Laptop snapshot (full library).** On the Mac, in the repo:

  ```sh
  npx tsx scripts/pack-hosted-data.ts
  brew install railway      # or: npm i -g @railway/cli
  railway login && railway link
  railway volume files upload data/hosted-data.tar.gz hosted-data.tar.gz --overwrite
  railway redeploy
  ```

  On boot the start script unpacks it over the hosted data and deletes the pack once it has loaded (the volume is only 500 MB, so keep your own copy). Uploading a new snapshot later replaces everything on the hosted copy, including anything Nikki changed there. The database it replaces is moved to `data/backups/hosted.sqlite.pre-restore-<time>` (with its `-wal` and `-shm` files) rather than deleted (D-050); to go back, move those three files back over `data/hosted.sqlite` and restart.

## Errors and health (G-14)

Every log line is one JSON object with `level`, `scope`, `message` and its fields, already scrubbed of keys, cookies and email addresses. In Railway's log view, `@level:error` finds the errors; the "Reference …" a person sees on an error page is the `ref` field. With `ERROR_TRACKER_DSN` set, the same errors also reach the tracker, grouped by where they happened.

A super admin signed in can open `/api/health?deep=1` for the state behind the plain health check: the job queue, each background task's last run (a task that stops running also shows on Today), AI errors in the last hour, the last backup, free space on the volume, and whether OpenAI and TypeSafe answer. Anyone else gets the plain `ok`, which is what Railway's health check reads.

## Backups (D-165)

Railway's Hobby plan has no volume backups, so the app makes its own. Each night after 3 a.m. Central it packs a consistent copy of the database and the packages, intake, library, uploads and exports folders and the files people attached in Ask (the same pack `start-hosted.sh` restores) and puts it in a Railway storage bucket, off the volume. It keeps every night for two weeks, then one a week (Mondays) for two months. A failed night becomes an act on Today (D-162). Only the live site backs up: a staging copy stays off unless `BACKUP=on`. `BACKUP=off` stops it.

### One-time setup (Connor)

1. Railway › TSI RFX Platform › production › **Create › Bucket**. Any name and region.
2. Open the bucket › **Credentials**. Under the presets, pick the one that adds its variables to the **tsi-rfp-platform** service (`BUCKET`, `ENDPOINT`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `REGION`, or the AWS SDK preset's `AWS_S3_BUCKET_NAME`, `AWS_ENDPOINT_URL`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_DEFAULT_REGION`; either works). If the tab says the bucket uses path-style URLs, also add `BUCKET_URL_STYLE` = `path` to the service.
3. Deploy the staged changes. Then in the app, Settings › System › Backups › **Back up now**, then **Test the latest backup**. The test downloads the newest backup, opens it to the side and counts its RFPs, library entries and files; the site is never touched.

### Restoring

From the Mac, in the repo, linked to the project (`railway link`):

```sh
railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/restore-backup.ts list     # what the bucket holds
railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/restore-backup.ts restore  # the newest, or: restore 2026-10-01
railway redeploy
```

`restore` only downloads the backup to `data/hosted-data.tar.gz` and checks it reads whole; the site keeps its data until the restart. On boot `start-hosted.sh` sets the current database aside in `data/backups` (never deleted) and unpacks the backup, as for a laptop snapshot above. Files added since the backup stay on the volume. The volume needs room for the download: check the backup's size in `list` against the space left.

If the volume itself is gone, attach a new one at `/app/data`, then run the same steps.

## Secrets stored in the app (G-32c)

A wake address on Settings › Agents keeps a signing secret, and a Claude routine's token, in the database. With `SECRETS_KEY` set on the service they are stored encrypted (AES-256-GCM); without it they are stored as they are, and Settings › Agents says so. To turn it on:

1. Make a value: `openssl rand -base64 32`. It must be 32 characters or more: a shorter value stops the server starting (the running deploy stays up and the log says why).
2. Railway › tsi-rfp-platform › Variables › `SECRETS_KEY` = that value, and deploy.

Secrets saved before then are encrypted the first time they are used. Keep the value somewhere safe beside the other service variables: if it is lost or changed, the app can't read what it encrypted, turns those wake addresses off, and says so; saving each address again (and pasting a routine's token again) makes new ones. A backup carries the encrypted values, not the key.

## Scripts on the live copy run as node

`railway ssh` opens a root shell, but the app runs as `node`. A script run as root while the app is up can create the database's `-wal` or `-shm` file as root, and the app then can't write its own database until the next deploy re-owns the volume. So every `railway ssh` command that touches the live database, or anything under `/app/data`, runs as node:

```sh
railway ssh -- env HOME=/home/node setpriv --reuid=node --regid=node --init-groups npx tsx scripts/<script>.ts
```

A script that opens the live database as root says so in one warning line. Files a root script leaves under `/app/data` (a restore download, an upload) are handed back to node on the next start.

A script that writes first copies the database to `data/backups/before-<script>-<time>.sqlite` and takes a bucket backup where backups run (`src/lib/backup/safety-copy.ts`, D-645). It needs free room for twice the database, or it stops before writing. Once its copy is saved (and the bucket backup taken) it removes the older `before-*` copies past the newest three, whichever script made them; the `*.pre-restore-*` files and the bucket's backups are never touched.

## HSTS preload (later, with a custom domain)

`Strict-Transport-Security` carries `includeSubDomains` (`next.config.ts`). `preload` waits for a domain TSI owns: the preload list takes only a registrable domain whose every subdomain serves HTTPS, so it can't cover `*.up.railway.app`. When the custom domain is set up, add `preload` and submit the domain at hstspreload.org.

## Scanned pages (D-197, D-201)

`SCAN_READ=on` makes the app read scanned PDF pages off their picture, in a background job of its own (`ocr`, two at once, each in a child process the app ends after the file). Unset, a PDF reads exactly as before. Turn it on once, in Railway's variables, after the Requirements screen for scans is live; turning it off stops new scans being read and leaves what was read as it is. The engine needs no network and no download: its words, core and language data are in the image (`Dockerfile` keeps the four core variants and loads each at build, so a missing one fails the build). A scan is read about 1 to 6 seconds a page and holds about 450 MB while it runs.

The `check` job's 30-minute ceiling (`.github/workflows/ci.yml`) is for the scanned-page tests, which run the real engine (`vitest.config.ts` runs those two files one at a time in their own project). CI runs them as their own step (`vitest run --project scans`, 8-minute limit) after the rest (`--project unit --project unit-shared`: files that replace a module, the environment, a global or the clock run in a fresh module graph each, the others share one per worker). If the scans step runs over about 3 minutes, or the `check` job's total passes 25 minutes (5 under the 30-minute ceiling), whichever step grew, act: move the scanned-page tests to a job of their own behind a path filter, or trim what the slower step runs. `npm test` still runs both projects for local runs.

## The check after each deploy (D-428)

After a merge deploys, the Railway thread runs, with a super admin's read-only key named "health" from Settings › Agents:

```
SIGNET_HEALTH_KEY=rfx_… npx tsx scripts/after-deploy.ts --commit <merge sha>
```

It waits up to 30 minutes for that commit to answer, watches it for 30 minutes, and prints "Passed" or "Failed" with one plain line per failure, for example "Commit 1c87c75 started 14:02 Central. Watched 30 minutes. No errors. Passed." It only reads, and it refuses a key that could change anything. Proxy 502s during the restart are not in it: read Railway's logs for those. Exit 0 passed, 1 failed, 2 could not check.

## The weekly walk (D-428)

The weekly walk is a weekly check of the main flows. `npm run walk` builds main and walks those flows in a browser on the fixture, in a folder of its own, never on live. It refuses to start with an AI provider key set (run it as `env -u OPENAI_API_KEY -u TYPESAFE_API_KEY npm run walk` where the shell has one) or with a `data/` folder in the repo. The report is `walk-results/report.txt`, with a screenshot per failure under `walk-results/`. It runs every Monday at 05:47 Central as a scheduled task, which starts its own thread in the project with the report. `--no-build` reuses the last build.

## Rolling back live (today, while live deploys `main`)

`rollback.yml` works only once live deploys the `production` branch (below). Until then, a bad release is undone in Railway, then on `main`. Whoever notices tells the coordinator first, which holds the merge slot.

1. **A flag, if the change is behind one.** Railway › tsi-rfp-platform › Variables: set it `off` and deploy the staged change. That is a restart, no build (a few seconds to a few minutes of 502s, as in step 2).
2. **Otherwise, the last good deployment.** Railway › tsi-rfp-platform › Deployments. Find the deployment before the bad one by its commit message (the PR number), not by its status: every deployment but the live one shows **Removed**, and a removed one can still be rolled back. Its ⋯ menu › Rollback (Redeploy on older Railway menus; the Railway connector's `redeploy` with that `deploymentId` does the same). It reuses that deployment's image, so there is no build. In the practice run on 28 Oct (#815 back to #798 and forward again) each switch reached Success in about a minute, and `/api/health` failed for about 15 seconds; a deploy that runs a long migration or swaps during heavy use can take longer, up to the 2.5 minutes seen on 22 Oct. Check `/api/health` answers 200 and the deployment shown as Active is the one you picked (health alone doesn't prove which build is up). The rollback appears as a new deployment on the old commit; the bad one turns Removed.
3. **Migrations stay.** The database keeps every migration the bad release applied; the older code runs against the newer tables. That holds because migrations only add (`AGENTS.md`). A release whose migration rewrote rows can't be rolled back this way: restore a backup instead (Backups, above), with Connor.
4. **Revert on `main` before anything else merges.** The next merge redeploys `main`, bad change included. The thread that owned the PR opens a revert PR (`git revert -m 1 <merge sha>`), tier 2, and takes the slot first. Railway Rollback is a stopgap until that merge deploys.
5. **Record it.** A row in `docs/reviews/escapes.md` if a reviewer could have seen it in the diff, and a line in the week's retro either way.

Who presses: Connor, or a thread with his go for that rollback. Practise it once at a quiet time, so the first rollback isn't during an incident.

## Staging copy (D-104)

Planned (D-104): once the one-time setup below is done, merges no longer restart the live site. `main` deploys to a **staging** copy; the live site deploys the `production` branch, which moves only when someone runs **Actions › Promote to live**.

```
PR ──merge──▶ main ──Railway──▶ staging  (own volume, fixture or a pack, "Staging" marker on every page)
                 └─Promote to live─▶ production ──Railway──▶ live site
```

- **Promote to live** (`.github/workflows/promote.yml`) fast-forwards `production` to the tip of `main`, or to a commit you name. It refuses a commit that isn't on `main` or whose CI isn't green: `check`, which runs the tests, the audit gate and the secret scan (G-06; before D-237 the last two were a second job, `security`, which must be green on the commits that had it). The live site restarts for about a minute, so run it when no one is mid-task.
- **Releases** (G-02b). Each promote tags the commit `live-YYYY.MM.DD` (`.2` for a second that day) and makes a GitHub release listing the merges since the last one: the repository's Releases page is the changelog. The tag is the version, in place of a `package.json` version and a CHANGELOG.md, so a promote needs no commit on `main`. Settings › System names the commit the site runs, so you can match it to its release. A rollback makes no release; the site then runs an older release's commit.
- **Staging's data** is its own: a separate volume, database and spend ceiling. Uploading a pack to staging (`railway volume files --environment staging --volume <staging volume> upload …`) never touches the live data.
- **Roll back live** (`.github/workflows/rollback.yml`, G-02) moves `production` back to a commit it already ran, when a release goes wrong. It refuses a commit production never had or whose CI isn't green (the same check and security jobs promote waits on; security only where that commit had it), and, unless you tick "Go back past database migrations", one that would step over a migration: the database keeps a migration's changes, so the older code must tolerate them (additive ones usually are). Promote to live moves forward again once `main` is fixed. Before staging is set up, use Railway's **Redeploy** on an earlier deployment instead.
- **The marker.** Railway sets `RAILWAY_ENVIRONMENT_NAME`; any environment but `production` shows a Staging tag in the top bar (`src/lib/shell/site-env.ts`). A laptop shows nothing.

### One-time Railway setup (Connor)

1. GitHub › Actions › **Promote to live** › Run workflow. This creates the `production` branch at today's `main`.
2. Railway › TSI RFX Platform › production › tsi-rfp-platform › **Settings › Source › Branch**: `production`.
3. Environment menu › **New environment** › *Duplicate* production, name it `staging`. In staging, set the service's branch to `main`.
4. In staging, check the service has its **own new volume** at `/app/data`, not `rfx-data`.
5. Staging variables: its own `SITE_PASSWORD`, `OPENAI_SPEND_CEILING_USD` = `3`, `SEED_FIXTURE_ON_EMPTY` = `1` (or upload a pack instead). Keep `OPENAI_API_KEY`, `TYPESAFE_API_KEY`, `AI_DEFAULT_PROVIDER`.
6. Staging › Settings › Networking › **Generate Domain**. Optional: turn on **Serverless** so staging sleeps when idle.
7. GitHub › Settings › Branches › add a rule for `main`: require the `check` status check before merging (G-06; it includes the audit gate and secret scan since D-237).

### Secret scan (G-06)

CI's `check` job scans the files on each run with gitleaks (and `security.yml` each Monday) (pinned, checksum checked; the `gitleaks/gitleaks-action` is the fallback if the download ever moves). It reads the files, not the history, so run one scan of the history once from a Mac with gitleaks installed: `gitleaks detect --source . --redact --config .gitleaks.toml`. Anything it finds is rotated with the provider, not just deleted.

### Adding a dependency (G-06)

Each new runtime package lands in its own PR. `package.json` takes a caret range (a dev dependency pins the exact version), and the lockfile's `integrity` is the pin: `npm ci` refuses a tarball that doesn't match. Before the package goes in:
- check the registry's `dist.integrity` against a hash of the packed tarball;
- read what the tarball imports;
- confirm it has no install scripts.

On every later bump, three things each check one part:
- Dependabot opens the PR.
- The audit gate fails on a high or critical advisory.
- `src/lib/deps/install-scripts.test.ts` fails if any package not on its list starts running a script on install.

None of these reads the new code. Whoever reviews the bump reads the changelog and the tarball diff.

| Package | Licence | Added for | Notes |
|---|---|---|---|
| `@shadcn/react` | MIT (Copyright (c) 2023 shadcn) | Ask's transcript scrolling (R6, `./message-scroller`) | No dependencies; imports only `react`; no install scripts |
| `autocannon` (dev only) | MIT | The load run (G-30, `scripts/load/run.mjs`) | Pinned to 8.0.0; nothing in `src` imports it, so it is never in the app bundle (the image copies `node_modules` whole); no install scripts |
| `tesseract.js` | Apache-2.0 | Reading scanned PDF pages (parsing step 4, `src/lib/ingest/passages/ocr-child.mjs`) | Pinned to 7.0.0. Runs in a child process of its own, ended after every file. Started with `workerPath`, `corePath` and `langPath` pointing into `node_modules`, `cacheMethod: "none"`: it never downloads anything (a test runs it with the network taken away). Its one install script is `opencollective-postinstall || true`, which prints a donation line and nothing under CI (listed in `install-scripts.test.ts`). Its other dependencies (`bmp-js`, `idb-keyval`, `is-url`, `node-fetch`, `regenerator-runtime`, `wasm-feature-detect`, `zlibjs`) are MIT or Apache-2.0 |
| `tesseract.js-core` | Apache-2.0 | The engine's WebAssembly, for `tesseract.js` | Pinned to 7.0.0. The Dockerfile keeps only the four SIMD builds `tesseract.js` picks between (`simd` and `relaxedsimd`, plain and LSTM; about 13 MB of 44) and fails the build if any doesn't load. 7.0.0 loads the plain pair today (its Node loader is handed a boolean where it tests for an engine mode); the LSTM pair is kept for a release that fixes that |
| `@tesseract.js-data/eng` | MIT (the data inside is Tesseract's `tessdata_best`, Apache-2.0) | English words for the engine | Pinned to 1.0.0; about 3 MB, read from `node_modules` (the `4.0.0_best_int` folder); no code |
| `@napi-rs/canvas` | MIT | Drawing a scanned page to a picture for the engine (and the test scans) | Pinned to 1.0.9. Already in `node_modules` as pdf.js's optional dependency; now named so a bump is reviewed. No install scripts (its prebuilt binary arrives as an optional package per platform) |

## Later: Vercel

Turso with the async Drizzle libSQL driver, Vercel Blob for files, Vercel Pro, `maxDuration` on the routes that run model calls. `SITE_PASSWORD` and the spend ceiling carry over unchanged.
