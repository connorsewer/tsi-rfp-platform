# Security

## Reporting a problem

Use GitHub's private reporting on this repository (Security › Report a vulnerability), or contact
the maintainer, @connorsewer, on GitHub. Please don't open a public issue. Expect an answer within
two working days; we'll say what we found and when it is fixed.

## What the app does today

A short, honest summary for anyone assessing it. Evidence is in the code paths named.

- **Sign-in.** Each person signs in with an email and password (scrypt hashed); roles are super
  admin, writer and viewer (`src/lib/auth/accounts.ts`, D-089). Sessions last 14 days from last
  use. Repeated wrong passwords lock the address out for a while (`src/lib/shell/request-guard.ts`).
  There is no single sign-on or MFA yet (Entra is designed in `docs/work-orders/WO-entra.md`).
- **Every change is checked.** Each server action names the gate it reaches, held by a test
  (`src/lib/shell/action-gates.ts`). Pages are closed by default except sign-in, invite links,
  review links and the health check (`src/lib/shell/site-gate.ts`).
- **Agent keys** (`/api/mcp`) are random, stored only as a hash, expire within 30 days, carry a
  daily spend cap, and stop working when their person is turned off or made a viewer.
- **Review and invite links** carry random tokens stored only as hashes, expire, and can be revoked.
- **Browser protections.** A nonce-based Content Security Policy, frame denial, no referrer,
  HSTS, origin checks on writes, and size and rate limits on posts (`next.config.ts`,
  `src/lib/shell/csp.ts`, `src/proxy.ts`).
- **The record.** Every change writes a workflow event through one writer
  (`src/lib/domain/events.ts`), including model and time-zone changes, sign-ins, refused
  sign-ins and backup runs.
- **AI.** Model calls go to OpenAI and TypeSafe (and Anthropic when chosen). Text from outside the
  company (buyer documents, emails) is marked untrusted before a model reads it, and the AI can't
  approve or submit anything. Spend has weekly limits per person and per provider (D-182).
- **Dependencies.** CI fails on a high or critical advisory in what the app ships
  (`src/lib/deps/audit-gate.ts`), scans for committed secrets, and Dependabot proposes updates monthly.
- **Data.** One SQLite database and files on one Railway volume, US-hosted, with nightly backups
  to a separate bucket once it is set up (D-165). Nothing is encrypted at the application level.

## Known gaps

The enterprise readiness review (9 October 2026) lists them with their order: single sign-on and
MFA, per-RFP access, a tamper-evident and exportable audit log, retention and erasure, encrypted
storage of integration secrets, a non-root container, centralised logging, and provider
data-processing terms.
