# Signet (TSI RFP platform)

Next.js 16 + SQLite app that runs TSI's bids from intake to submission. Every merge to `main` deploys to the live site.

- Before a push: commit everything, then `npm run check:push`. The pre-push hook refuses a push it did not see pass. Never skip it.
- Decision (D-NNN), migration and other numbers come from the coordinator. A decision gets an entry and an index row in `docs/DECISIONS.md`.
- A change people can see adds a dated line at the top of `LINES` in `src/lib/tour/whats-new.ts`. check:push asks for it on screen changes; if nobody sees a change, a commit says `Whats-new: none <reason>`.
- Changing live data, or a migration that rewrites rows, waits for Connor's go.
- Nothing may stop the team moving a bid forward (D-545): checks and sign-offs are records, never gates.
- Words people read: plain English for readers of English as a second language: no idioms, no contractions. Say "TSI".
- Comments say what the code cannot (a rule, a D-NNN), never where a change came from. No real client, buyer or team names in code or tests.
- A test must fail only when behavior a person or caller relies on breaks.
- The rules every change follows are in `src/lib/rules.ts`; a comment cites one as `rules.ts rule N` or `CONVENTIONS.<key>`. UI work follows `docs/DESIGN.md`.
- Read `node_modules/next/dist/docs/` before Next.js code; AI SDK is v7 and Zod v4.
