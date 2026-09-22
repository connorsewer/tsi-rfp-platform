# Build board — TSI RFX Platform demo

Demo: Friday 2026-09-25 for Nikki Parker. Plan: `spec/DEMO-BUILD-PLAN-2026-09-21.md` in the Cowork project folder. This file is the board and the recovery point. Update at every hand-off. Context percentage goes in the log line.

## State right now

**Overnight session (Fable, kickoff 2026-09-22) running the numbered list in `spec/KICKOFF-2026-09-22-overnight.md`.** Wednesday modules (extract, command center, decide) reviewed and fixed. Package tab and `draft` building on Opus. OpenAI is the working provider (D-011); Anthropic has no credit. `npm run demo:reset` rebuilds the demo state for rehearsals. **For Connor in the morning: read the log's last line, then `deliverables/demo-talk-track.md` in the Cowork project folder.**

## Task graph (one row per module; day order from plan §6)

| # | Module / item | Day | Depends on | Owner | State | Notes |
|---|---|---|---|---|---|---|
| 0.1 | Project folder tidy (work/, deliverables/, PROJECT.md, spec/README.md) | Mon | – | coordinator | done | |
| 0.2 | Repo: Next 16, TS strict, Tailwind 4, shadcn, Drizzle + better-sqlite3, Vitest | Mon | – | coordinator | done | AI SDK v7, Zod v4 |
| 0.3 | Shared contracts: enums, schema, SourceReference, AiTask, provenance, task schemas 001–009 (+011), policy | Mon | 0.2 | coordinator | done | 4 seam tests pass |
| 0.4 | `.env` from key files; `.env.example`; UI skills saved to `.claude/skills/` | Mon | 0.2 | coordinator | done | keys never leave `.env` |
| 1.0 | TypeSafe citation-check spike (5 Saskatchewan answers, 30 min) | Mon | 0.3, .env | coordinator | done | 11/12 right, 147 ms median; build the typesafe adapter (docs/spikes/) |
| 1.1 | `ai-gateway`: generate (two-provider test), judge (typesafe + llm-fallback), spend ceilings, cost telemetry, settings rows | Mon | 0.3, 1.0 | sonnet + coordinator review | done | OpenAI live test passed ($0.0013); Anthropic blocked on credit; 3 review fixes (see commit 94220f0) |
| 1.2 | Sonnet recon: structure of the 524k-word library doc + Responsive export + KB front matter | Mon | – | sonnet | done | docs/recon/library-structure-2026-09-22.md; mammoth OOMs on the library doc, parse XML |
| 1.3 | `ingest`: upload, inventory (task 002), PDF/DOCX/XLSX text with locators -> document_chunks, filename preservation, checksums | Mon | 0.3 | sonnet + coordinator review | done | demo packages: Saskatchewan, Unity Health, Denver Health |
| 1.4 | `retrieve`: import library doc, Responsive export, KB, facts registry (+D1/D3 overlay) into content_items; FTS5; two-phase search -> retrieval_snapshots | Mon | 0.3, 1.2 | opus + coordinator review | done | 3,520 items, 180 MB RSS; fixed exceljs stream race; day-1 reviewer covers the rest | dedup by question text; usage_count sorts |
| 1.5 | App shell: layout, nav, TSI tokens, command center skeleton, RFP detail tabs | Mon | 0.2 | opus + coordinator review | done | build green; browser-checked /work, /rfps/[id]/timeline, /settings, /policy | skills: impeccable, tsi-design-system, interface-design, baseline-ui |
| 1.R | Day-1 review (fresh opus): contradictions, broken seams, human-gate bypasses | Mon | 1.1–1.5 | opus + coordinator | done | 30 findings; blocker + 5 highs fixed; 24 medium/low logged in docs/reviews/2026-09-21-day-review.md for Wed morning |
| 2.1 | `extract`: tasks 003, 004, 005 with source_references; conflicting-field flag | Mon night | 1.1, 1.3 | opus + coordinator review | done | reviewed 918b689: re-runs idempotent (fields replaced unless human-confirmed; requirements and gates dedup) |
| 2.2 | `decide`: tasks 006, 007, 008; decision package w/ judge dimension scores + weight sliders; bid decision (override keeps rec); tier assignment; pre-decision auth; plan back-planned | Wed | 1.1, 2.1 | opus + coordinator review | done | 33bfa33; previous session browser-checked and fixed 4 defects; overnight added kickoff.waived event (fbe0633) |
| 2.4 | Package tab: inventory by original filename, portal checklist attestation form, `attestPackage` moves package_acquisition -> package_ready | Wed night | 1.3 | opus + coordinator review | done | 6ea8dcf; browser-checked |
| 2.3 | Command center: 3 RFPs, state/owner/next/due/blockers; intake classification (task 001) with confirm; audit timeline | Mon night | 1.5 | opus + coordinator review | done | reviewed 918b689: duplicate direction fixed (original was flagged as duplicate of its own resend), detail page read-only, selfcheck on a scratch db |
| 2.R | Wednesday review | Wed | 2.1–2.3 | opus | todo | |
| 3.1 | `draft`: task 009 from frozen snapshot; confidence bands; citation check + rerank via judge | Thu | 1.4, 1.1 | opus + coordinator review | done | 705b2f7; two live drafts (RBAC 7 green; MFA 6 green 1 amber), $0.10 each at placeholder price |
| 3.2 | `governance`: number check (flag), D3 rule, trust-status flag, promise expansion via judge, registry matching | Thu | 3.1 | opus | in progress | P0; WO-governance.md; delivers GovernancePanel + registry sub-route, coordinator wires into drafting page |
| 3.3 | `review`: per-answer states, edit in place, approve, risk triage, SME questions (task 011), dispatch approval, status | Thu | 3.1, 3.2 | opus | in progress | P0/P1; WO-review.md; nothing sends |
| 3.4 | `export`: DOCX of approved answers; XLSX fill-in-place (Appendix E); settings + cost per RFP; policy page | Thu | 3.3 | opus | todo | P0 |
| 3.5 | P2 only if P0+P1 green: library browse + approve -> ledger; submission checklist/auth/receipt; Zoho preview + CSV; outcome record | Thu | 3.4 | opus | todo | P2 |
| 3.R | Thursday review + adversarial pass on uncited or numeric claims | Thu | 3.1–3.5 | opus | todo | |
| 4.1 | Rehearsal 1 and 2 of plan §4 script in the browser; fix breaks | Fri | all | coordinator | todo | |
| 4.2 | `deliverables/demo-talk-track.md` | Fri | 4.1 | coordinator | todo | |
| 4.3 | `deliverables/openai-business-case-and-token-budget.md` (measured tokens; OpenAI price page fetched) | Fri | 4.1 | coordinator | todo | |

## Blockers and open inputs

- Anthropic credit on hold (Connor, 2026-09-22). OpenAI is the working provider (D-011); the $10 ceiling in `.env` is the live limit. Watch spend on the settings page; Connor raises `OPENAI_SPEND_CEILING_USD` if the reasoning tier needs it.
- OpenAI key is in `.env` but restricted until IT approval (plan §8b). Ceiling $10. Live two-provider test used $0.0013.
- Connor's Anthropic key was not in the shell env; using the "TSI Marketing Machine" key file (DECISIONS.md D-003). Connor can swap the `.env` line.
- No original solicitation PDF from Nikki. Belleville `PreviewMyBid.pdf` covers the portal moment if needed.
- The reasoning-tier model id `gpt-6-astra` (D-011) is not on OpenAI's public price page (fetched 2026-09-22; see the Cowork project `research/openai-pricing-snapshot-2026-09-22.md`). The gateway prices it from a local placeholder ($10/$50 per 1M), so recorded reasoning costs are estimates. The business case prices from listed models and says so.

## Log

- 2026-09-21 19:35 — session start. Read plan, vault contracts, environment. Context ~15%.
- 2026-09-21 19:55 — Phase 0 done: scaffold, deps, `.env`, contracts, seam tests (4 pass), lint, typecheck, docs, UI skills. Context ~25%.
- 2026-09-21 20:30 — Opus spike agent died 3x on API 5xx; coordinator ran the spike: 11/12 right, median 147 ms, recommend typesafe adapter. Recon done (821 library entries, join Responsive by Question Id). Ingest builder launched. Skills-refresh (Sonnet) running per Connor. Context ~40%.
- 2026-09-21 21:20 — Ingest and gateway reviewed and committed (ingest blanking bug fixed: it had cleared the cover tab, not TSI's answers; gateway: object-rooted fallback schema, score mapping, one AI-TASK-002). Retrieve and app shell launched on Opus. Anthropic credit blocker logged. Context ~52%.
- 2026-09-21 21:45 — Retrieve built on Opus (2,296 lines; 3,520 content_items imported at 180 MB RSS). Coordinator review IN PROGRESS: read `import/index.ts` (OK; note O(n²) people dedup, fine at 54). One test fails in `import.test.ts` "importAll ... idempotent" — diagnose first. Still to read: import/{library-doc,responsive,kb-wiki,facts-registry,sme-list}.ts, fts.ts, search.ts, rerank.ts, snapshot.ts, retrieve.ts, selfcheck.ts. Retrieve NOT committed yet. App shell builder (Opus) running. Context ~70%, compacting.
- 2026-09-21 22:30 — Retrieve and shell committed (17629b2, 3eda980). All Tuesday P0/P1 modules exist a day early. Dev server on :3000 (shell builder's). Day-1 Opus reviewer running. Next: apply review findings, then Wednesday work orders (extract, decide, command center/intake). Context ~75%; compaction due.
- 2026-09-21 23:05 — Day-1 review applied: blocker (importer granted approved trust) and 5 highs fixed; promoteContentItem added as the only trust writer. 56 tests green. NEXT SESSION START: read docs/reviews/2026-09-21-day-review.md medium/low rows, fix H4/H5 + mediums, then write WO-extract, WO-decide, WO-command-center (Wednesday) and launch on Opus. Context ~79%.
- 2026-09-21 23:35 — Day-1 mediums fixed (0973b17). WO-extract, WO-decide, WO-command-center written (26abe10). extract + command-center builders launched on Opus. NEXT: when each lands -> full coordinator review (tests, typecheck, lint, build, selfcheck, read code), fix, commit; then launch decide (Opus) with WO-decide.md. Anthropic credit still blocked. Context ~80%, compaction expected.
- 2026-09-22 00:05 — extract landed (104 tests green), committed as recovery point; FULL REVIEW STILL DUE (read src/lib/extract/*.ts, the two tab pages, run selfcheck). Seam issues from its report: (a) nobody writes lifecycle_state package_acquisition -> package_ready; the attestPackage path in ingest/portal-checklist.ts should transition it (coordinator to add); (b) command-center builder's src/app/work/actions.ts:61 has a non-async server action that 500s every page (builder still running; verify fixed on landing). Launching decide next.
- 2026-09-22 00:20 — command-center landed and committed as recovery point (104 tests, build green, browser-checked by builder). FULL REVIEWS DUE for extract and command-center. Then: add lifecycle_state transition to attestPackage; launch decide (WO-decide.md, Opus). Two builder slots free.
- 2026-09-22 00:50 — Connor: OpenAI is the working provider (D-011), repo pushed to github.com/connorsewer/tsi-rfp-platform (private). Overnight kickoff written: Cowork project `spec/KICKOFF-2026-09-22-overnight.md` (numbered order of work through rehearsals and deliverables). A task chip in the desktop app starts a fresh Fable session with it; this session continues meanwhile. decide builder running.
- 2026-09-22 01:40 — decide committed (feat(decide)) by the previous session; kickoff.waived added to enums. OpenAI ai_runs are priced correctly (3–6 c per reasoning call). Remaining decide notes handed to the overnight session. Previous session now stands down.
- 2026-09-22 ~01:45 (overnight session) — Kickoff item 1 done: extract + command-center reviews applied (918b689), attestPackage lifecycle transition + Package tab WO written, Opus builder launched. Item 2: decide reviewed (tests 31 green, pages render, kickoff.waived emitted, fbe0633). Thursday event types added to the enum. `draft` builder launched (WO-draft). `scripts/reset-demo.ts` + `npm run demo:reset` for rehearsals (37f9383); a test run against a copied db deleted the live package files (script now guards on DATABASE_PATH); all 13 restored from source by checksum. Stray second Saskatchewan RFP (intake selfcheck artifact) repointed to the demo RFP. 141 tests green. Context ~45%.
- 2026-09-22 ~02:40 (overnight) — Package tab reviewed and committed (6ea8dcf). Demo-critical fix: every OpenAI reasoning run of AI-TASK-006/007/008 had declined (shared prompt demanded a source id on every statement); prompts reworded, live re-test completes package/tier/plan (08b132d). Extraction quality fix: fast tier emitted page footers as mandatory "security" gates; noise filter + registry facts to the gate assessor (bba7e3c); full live extraction re-test running on a scratch db (19 metadata fields so far). Draft reviewed and committed (705b2f7). Governance and review builders running. OpenAI spend ~$1.20 of $10. Context ~55%.
