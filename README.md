# TSI RFX Platform

One Next.js app (App Router, TypeScript, SQLite) that takes an RFP from intake to submission and
outcome, with a library of past answers, an AI assistant (Ask) and an agent endpoint. It runs on
Railway for TSI.

- **How the code is organised and the rules every change follows:** [`AGENTS.md`](AGENTS.md).
- **Where the build stands:** [`docs/STATUS.md`](docs/STATUS.md). Decisions: [`docs/DECISIONS.md`](docs/DECISIONS.md).
- **Words the app uses:** [`docs/GLOSSARY.md`](docs/GLOSSARY.md). Design rules: [`docs/DESIGN.md`](docs/DESIGN.md).
- **Reporting a security problem:** [`SECURITY.md`](SECURITY.md).

## Run it on a laptop

Node 22 (`engines` in package.json).

```sh
npm ci
cp .env.example .env.local   # fill in only what you need; every name is explained there
npm run dev                  # http://localhost:3000, database at data/rfp.sqlite
```

With no AI key the app runs, and anything that calls a model says so. `npm run demo:reset` loads the demo data.

## Checks

What CI runs on every pull request (`.github/workflows/ci.yml`):

```sh
npm run typecheck && npm run lint && npm test && npm run eval:ci && npm run build
npm run audit:gate           # dependency advisories in what the app ships
```

CI also scans the tree for secrets with gitleaks (`.gitleaks.toml`).

## Operating the hosted copy

Everything about the live site is in [`docs/DEPLOY.md`](docs/DEPLOY.md):

| Task | Where |
|---|---|
| Variables and switches | DEPLOY.md "Railway setup"; names in `.env.example` |
| Release to live | Merges to `main` deploy straight to live until the staging copy exists; then Actions › Promote to live (DEPLOY.md "Staging copy") |
| Roll back a bad release | Actions › Roll back live, or Railway › Redeploy on an earlier deployment before staging exists |
| Backups and restore | DEPLOY.md "Backups" (`scripts/restore-backup.ts`) |
| Turn a feature off fast | Its switch in `.env.example` (for example `ASK`, `AGENT_ACCESS`, `EMAIL`, `CRM_WRITE`), then Railway redeploys |
| Data scripts | `railway ssh -- npx tsx scripts/<script>.ts` (each script says what it changes) |
