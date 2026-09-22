# Build board — TSI RFX Platform demo

Demo: Friday 2026-09-25 for Nikki Parker. Plan: `spec/DEMO-BUILD-PLAN-2026-09-21.md` in the Cowork project folder. This file is the board and the recovery point. Update at every hand-off. Context percentage goes in the log line.

## State right now

**Phase 0 (setup) complete, 2026-09-21 evening.** Repo scaffolded, contracts written, tests green, first commit. Next: Phase 1 (Tuesday) starting with the TypeSafe citation-check spike.

## Task graph (one row per module; day order from plan §6)

| # | Module / item | Day | Depends on | Owner | State | Notes |
|---|---|---|---|---|---|---|
| 0.1 | Project folder tidy (work/, deliverables/, PROJECT.md, spec/README.md) | Mon | – | coordinator | done | |
| 0.2 | Repo: Next 16, TS strict, Tailwind 4, shadcn, Drizzle + better-sqlite3, Vitest | Mon | – | coordinator | done | AI SDK v7, Zod v4 |
| 0.3 | Shared contracts: enums, schema, SourceReference, AiTask, provenance, task schemas 001–009 (+011), policy | Mon | 0.2 | coordinator | done | 4 seam tests pass |
| 0.4 | `.env` from key files; `.env.example`; UI skills saved to `.claude/skills/` | Mon | 0.2 | coordinator | done | keys never leave `.env` |
| 1.0 | TypeSafe citation-check spike (5 Saskatchewan answers, 30 min) | Mon | 0.3, .env | coordinator | done | 11/12 right, 147 ms median; build the typesafe adapter (docs/spikes/) |
| 1.1 | `ai-gateway`: generate (two-provider test), judge (typesafe + llm-fallback), spend ceilings, cost telemetry, settings rows | Tue | 0.3, 1.0 | opus | todo | Anthropic default; OpenAI one small call only |
| 1.2 | Sonnet recon: structure of the 524k-word library doc + Responsive export + KB front matter | Mon | – | sonnet | done | docs/recon/library-structure-2026-09-22.md; mammoth OOMs on the library doc, parse XML |
| 1.3 | `ingest`: upload, inventory (task 002), PDF/DOCX/XLSX text with locators -> document_chunks, filename preservation, checksums | Mon–Tue | 0.3 | opus | in progress | demo packages: Saskatchewan, Unity Health, Denver Health |
| 1.4 | `retrieve`: import library doc, Responsive export, KB, facts registry (+D1/D3 overlay) into content_items; FTS5; two-phase search -> retrieval_snapshots | Tue | 0.3, 1.2 | opus | todo | dedup by question text; usage_count sorts |
| 1.5 | App shell: layout, nav, TSI tokens, command center skeleton, RFP detail tabs | Tue | 0.2 | opus | todo | skills: impeccable, tsi-design-system, interface-design, baseline-ui |
| 1.R | Tuesday review (fresh opus): contradictions, broken seams, human-gate bypasses | Tue | 1.1–1.5 | opus | todo | |
| 2.1 | `extract`: tasks 003, 004, 005 with source_references; conflicting-field flag | Wed | 1.1, 1.3 | opus | todo | P0 |
| 2.2 | `decide`: tasks 006, 007, 008; decision package w/ judge dimension scores + weight sliders; bid decision (override keeps rec); tier assignment; pre-decision auth; plan back-planned | Wed | 1.1, 2.1 | opus | todo | P1; all decisions are human forms |
| 2.3 | Command center: 3 RFPs, state/owner/next/due/blockers; intake classification (task 001) with confirm; audit timeline | Wed | 1.5, 2.1 | opus | todo | P1 |
| 2.R | Wednesday review | Wed | 2.1–2.3 | opus | todo | |
| 3.1 | `draft`: task 009 from frozen snapshot; confidence bands; citation check + rerank via judge | Thu | 1.4, 1.1 | opus | todo | P0 |
| 3.2 | `governance`: number check (flag), D3 rule, trust-status flag, promise expansion via judge, registry matching | Thu | 3.1 | opus | todo | P0; pure TS + judge |
| 3.3 | `review`: per-answer states, edit in place, approve, risk triage, SME questions (task 011), dispatch approval, status | Thu | 3.1, 3.2 | opus | todo | P0/P1; nothing sends |
| 3.4 | `export`: DOCX of approved answers; XLSX fill-in-place (Appendix E); settings + cost per RFP; policy page | Thu | 3.3 | opus | todo | P0 |
| 3.5 | P2 only if P0+P1 green: library browse + approve -> ledger; submission checklist/auth/receipt; Zoho preview + CSV; outcome record | Thu | 3.4 | opus | todo | P2 |
| 3.R | Thursday review + adversarial pass on uncited or numeric claims | Thu | 3.1–3.5 | opus | todo | |
| 4.1 | Rehearsal 1 and 2 of plan §4 script in the browser; fix breaks | Fri | all | coordinator | todo | |
| 4.2 | `deliverables/demo-talk-track.md` | Fri | 4.1 | coordinator | todo | |
| 4.3 | `deliverables/openai-business-case-and-token-budget.md` (measured tokens; OpenAI price page fetched) | Fri | 4.1 | coordinator | todo | |

## Blockers and open inputs

- OpenAI key is in `.env` but restricted until IT approval (plan §8b). Ceiling $10.
- Connor's Anthropic key was not in the shell env; using the "TSI Marketing Machine" key file (DECISIONS.md D-003). Connor can swap the `.env` line.
- No original solicitation PDF from Nikki. Belleville `PreviewMyBid.pdf` covers the portal moment if needed.

## Log

- 2026-09-21 19:35 — session start. Read plan, vault contracts, environment. Context ~15%.
- 2026-09-21 19:55 — Phase 0 done: scaffold, deps, `.env`, contracts, seam tests (4 pass), lint, typecheck, docs, UI skills. Context ~25%.
- 2026-09-21 20:30 — Opus spike agent died 3x on API 5xx; coordinator ran the spike: 11/12 right, median 147 ms, recommend typesafe adapter. Recon done (821 library entries, join Responsive by Question Id). Ingest builder launched. Skills-refresh (Sonnet) running per Connor. Context ~40%.

