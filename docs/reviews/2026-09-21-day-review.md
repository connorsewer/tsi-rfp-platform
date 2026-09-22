# Day review — 2026-09-21 (fresh Opus, end of Phase 1)

Scope: `AGENTS.md`, `docs/STATUS.md`, `docs/DECISIONS.md`, the four work orders, then
`src/lib/{domain,ai-gateway,ingest,retrieve,shell}`, `src/app/**`, `src/components/**`,
`src/proxy.ts`, `src/config/policy.ts`. `ai-gateway/spike/` skipped. No file edited; no commit.

## Findings

| id | sev | file:line | what is wrong | why it matters | smallest fix |
|---|---|---|---|---|---|
| H1 | **blocker** | `src/lib/retrieve/import/index.ts:473` | `if (governance === "external-safe" && proofStatus === "verified") return "approved_with_conditions";` — an importer grants an *approved* `TRUST_STATUS` from document front matter. No human actor, no `verification_ledger` row. The same file's header says "nothing here may ever produce `approved_trusted`. Promotion is a human act recorded in `verification_ledger`" (`:17`). | Rule 12 puts "content promotion to trusted" on the always-human list. `/content` will show KB rows as approved with no ledger entry behind them, and `searchContent({trust:["approved_with_conditions"]})` will serve them as vetted. The letter of BR-012 is kept, the gate is not. | return `"review_needed"` on that branch; let the governance module promote. |
| H2 | high | `src/lib/retrieve/import/index.ts:190` | `UPDATE content_items SET … trust_status = ?, …` — the upsert rewrites `trust_status` on an existing row. | A rerun of `importAll` silently reverts a human promotion, with no ledger row and no workflow event. A machine path erasing a human decision. | drop `trust_status` from the UPDATE; set it on INSERT only. |
| H3 | high | `verification_ledger` (schema only); referenced once, in a comment at `import/index.ts:19` | No code writes the ledger, and no code path promotes trust status at all. | The always-human content-promotion gate does not exist yet, so it cannot be demonstrated. Wednesday's modules will invent their own path if this stays empty. | one `promoteContentItem(db, {content_item_id, to, actor_id, note})` that writes the ledger row and the status in one transaction, and is the *only* writer of `trust_status`. |
| H4 | medium | `src/lib/ai-gateway/gateway.ts:162` | `human_confirmed: false` is hardcoded; nothing in `src` ever sets it true. | The provenance field that records the human gate is write-once-false, so "a human confirmed this" is unrepresentable in `ai_runs`. | take it from `GenerateOptions`, or state in the talk track that confirmation lives in `extracted_fields.confirmed_by`. |
| H5 | medium | `src/lib/ingest/inventory.ts:76-85` | The model's output writes `document_type`, `version_status` and `required_for_response` straight onto `package_items`. `version_status: "reference"` is the very flag that excludes an item from classification (`:36`). | A model output can mark a required client artifact as not required, or as TSI's own reference, and quietly shrink the submission checklist. Not on the always-human list, but the checklist depends on it. | write the model's values to the row but have the submission checklist read only human-confirmed rows (or keep a `suggested_` prefix until confirm). |
| S1 | high | `src/lib/retrieve/snapshot.ts:42-53` | `snapshotId` hashes only the ordered `(content_item_id, content_hash)` pairs, then `onConflictDoNothing()` and "keep the first row". | Two requirements — or two RFPs — whose retrieval returns the same ordered set share one id, so the returned row carries the **first** requirement's `rfp_id`, `requirement_id` and `query`. Rule-2 provenance then cites the wrong requirement. | add `rfp_id` and `requirement_id` to the hash material. |
| S2 | medium | `gateway.ts:143`, `import/index.ts:456`, `retrieve.ts:66`, `inventory.ts:58`, `demo-load.ts:93`, `shell/actor.ts:5` | Six `actor_id` shapes: `"ai-gateway"`, `"retrieve.importAll"`, `"retrieve.retrieveForRequirement"`, `"ingest.runInventory"`, `"demo-load"`, `"nikki.parker"`. | The audit timeline (task 2.3) renders whatever is in the column; six conventions read as noise in the demo. | one const map in `src/lib/shell/actor.ts` and import it. |
| S3 | medium | `src/lib/domain/schema.ts:663` | `event_type: text().notNull()` — free text, no enum. Five spellings exist (`ai_run.completed`, `retrieval.snapshot_created`, `content.import_completed`, `package.inventory_recorded`, `rfp.created`). | Wednesday adds four modules of events; one typo makes a timeline row un-filterable and nothing fails. | add `WORKFLOW_EVENT_TYPE` to `enums.ts`, type the column. |
| S4 | low | `src/app/settings/actions.ts:7` | WO-app-shell item 7 asked for `loadDemoPackage` behind a guarded dynamic `import()`; it is a static top-level import. | Harmless now that ingest exists — recorded so nobody "fixes" the code back to the work order. | none. |
| R1 | medium | `contracts.ts:40` + `gateway.ts:52-54` | The contract says "Untrusted text is wrapped by the gateway" and rule 6 says to wrap in the gateway's markers, but `generate` only calls `task.buildPrompt(input)` and `detectInjectionHints(user)`. Fencing is each task's own call to `userPrompt(..., untrusted)` (`tasks/shared.ts:32`). | A task author who omits the second argument ships unfenced solicitation text and no test, type or gateway check notices. Eight more tasks land Wednesday and Thursday. | in `generate`, assert the built user prompt contains `UNTRUSTED_INSTRUCTION` whenever the task declares untrusted input. |
| R2 | medium | `src/lib/ai-gateway/judge.ts:113` + `spend.ts:71-78` | A TypeSafe run records `provider: tiers.fast.provider` with `cost_usd` from `TYPESAFE_PRICE_PER_CALL_USD` (as WO-ai-gateway item 6 specifies). | `spentSince(provider)` then charges TypeSafe spend against that provider's ceiling, and the settings Spend table shows TypeSafe money as OpenAI money against the $10 restricted ceiling. | keep the `provider` field as specified but set `cost_usd: null` for typesafe runs (price into `output`), or exclude `judge_adapter='typesafe'` from `spentSince`. |
| R3 | medium | `spend.ts:44` (`if (!price) return 0;`) + `spend.ts:73` (`coalesce(sum(cost_usd), 0)`) | An unpriced model estimates at $0 and persists `cost_usd: null`, so it never counts toward a ceiling. The settings form accepts any free-text model id (`settings/actions.ts:20`). | One typo in the model id on the settings page turns the spend ceiling off silently — the control the plan leans on for OpenAI. | refuse the call when `priceFor` returns null (or bill it at a conservative default and say so in the row). |
| R4 | low | AGENTS.md §"Provider usage" | "Bulk work never touches OpenAI" has no expression in code; the ceiling is the only control. | Fine for the demo, but do not claim enforcement on Friday. | say "ceiling-enforced, not routed" in the talk track. |
| R5 | medium | `import/facts-registry.ts:33-43`, `:128-158` | `FactRow` has `value_number` with no comparator, so `"$60B+"` (a floor) and `"4,900"` (exact) are indistinguishable. And `readFactsRegistry` appends the D1 overlay as a **separate** row (`demo-d1-company-headcount`, 10000) while the registry's own headcount row stays; the supersede exists only in prose (`note: "supersedes registry 4,900 for the demo"`). | Thursday's flag-mode number check (task 3.2) will see two live truths for headcount with no machine-readable winner, and will mark a true "10,000+" claim red against an exact 10000. This pre-empts the check before it is built. | add `comparator: "at_least" \| "exact"` and `supersedes: fact_id \| null` to `FactRow` now. |
| C1 | high | `src/app/work/actions.ts:34` | `submission_deadline: deadline ? new Date(deadline).toISOString() : null` — a `datetime-local` value has no zone, so it is parsed in the **server's** local zone, while the user types the real zone separately into `submission_timezone` (`:21`). | The stored instant is wrong by the offset. It drives the command-center order (`shell/prioritize.ts`) and every "days left". The metadata-extractor task is explicitly forbidden from this ("Assume a time zone", `tasks/metadata-extractor.ts:33`) — the intake form does it anyway. | store the wall-clock string as typed and keep the zone beside it; convert only at display. |
| C2 | high | `import/index.ts:333,348` | `const usedCount = m["Used Count"] ? Number(…) : (existing?.usage_count ?? null)` then `usage_count: Number.isFinite(usedCount) ? usedCount : null`. A present-but-unparseable Used Count ("3 times", "—") yields `NaN` and the row is written with `usage_count: null`. | It nulls out the Responsive usage count imported seconds earlier — the "gold signal" that breaks ties in `search.ts:94` and in the rerank. Silent quality loss across the library. | `Number.isFinite(usedCount) ? usedCount : (existing?.usage_count ?? null)`. |
| C3 | medium | `import/library-doc.ts:225` | `rec.question_id = rec.metadata["Question Id"] ?? ""` — no guard on empty. | Any entry whose metadata table labels the id differently gets `origin_ref: ""` (`import/index.ts:363`); they then all match each other through `findAnswer` and collapse into one row, each UPDATE overwriting the last, while `library_enriched` still counts up. A parser change would lose hundreds of answers and look healthy. | skip and count entries with an empty `question_id`. |
| C4 | medium | `src/lib/ingest/text/xlsx.ts:195` | `if (cell.formula) return cell.formula.startsWith("=") ? cell.formula : …` — a formula cell yields the formula text, never the cached value. | A requirement or answer computed by a formula reaches extraction as `=CONCATENATE(B2," ",C2)`, and its characters feed `totalLen[c]` in the layout heuristics. `cell.result` holds the value. | prefer `cell.result` when it is a primitive; fall back to the formula text. |
| C5 | medium | `src/lib/ingest/demo-load.ts:163-177` | `blankAppendixE` trusts `sheetLayout`'s `answer_column` with only a "did we clear anything" guard. When the keyword pass misses, the fallback at `xlsx.ts:125-129` takes "the first column right of the question that is under 50% filled" — which on a *filled* workbook is not the answer column. | This is the bug class that already bit once (STATUS log 21:20: "it had cleared the cover tab"). It clears the wrong column of the demo file and the loader still reports success. | assert `/substantiation\|response\|answer/i` against `layout.header[answer_column-1]` before clearing. |
| C6 | medium | `src/app/settings/actions.ts:41-48` with `demo-load.ts:96-100` | `loadDemoPackages` always inserts three new `rfp_opportunities` rows; `loadDemoPackage` has no idempotency. | Two clicks in a rehearsal give six RFPs and duplicate package items, on stage. | skip a package whose `rfp_name` already exists. |
| C7 | low | `src/lib/retrieve/fts.ts:118-123` | `seen.add(token); if (seen.size > MAX_TERMS) break;` — the break fires after the insert, so 41 terms pass, not 40. | Cosmetic. FTS syntax injection itself is sound (see seams). | move the check before the add. |
| C8 | low | `import/kb-wiki.ts:81` | `fs.statSync(full)` follows symlinks and throws on a dangling one; `current` is a symlink by design (`:6`). | One broken link in the KB aborts the whole import mid-way, after content rows are already written. | try/catch and skip. |
| C9 | low | `import/kb-wiki.ts:68` | `if (colon === -1 \|\| /^\s/.test(line)) continue;` — block-style YAML lists parse to `keywords: null` and the items vanish. | Those articles get no domain tags and drop out of filtered retrieval. Fine while every article uses inline arrays; nothing checks that. | count articles with a null `keywords` in `ImportCounts`. |
| C10 | low | `import/library-doc.ts:172` | `else if (tblDepth === 1) cellParas.push(p.text)` — paragraphs inside a nested table (depth ≥ 2) are dropped. | An answer containing a table within a table silently loses that text. | fold depth > 1 into the depth-1 cell text. |
| C11 | low | `src/lib/ingest/text/xlsx.ts:200-201` | `if ("richText" in v)` is checked at the top level only, so a hyperlink whose display text is rich text hits `String(v.text)` → `"[object Object]"`. | Junk text in a chunk. | recurse for `v.text`. |
| C12 | low | `import/facts-registry.ts:104,116` with `import/index.ts:404` | `fact_id: slug(label)`; two rows with the same Fact label collapse through `onConflictDoUpdate` with no warning. | A registry edit can silently drop a fact. | count collisions and report them in `ImportCounts`. |
| U1 | low | `src/app/settings/page.tsx:81` | `<PendingApprovalChip />` sits in a column headed "Status" on a per-provider row, so it reads as "this provider is pending approval" rather than "this ceiling is unapproved". | Copy precision on a screen that exists to prove the governance story. | move the chip next to the Ceiling cell, or head the column "Ceiling status". |
| O1 | low | `src/lib/retrieve/fts.ts:48-83` | `reindexAll` has no callers; `indexContentItems` has exactly one (inside `reindexAll`). The live path is `indexContentItem` (singular) from `writeRow`. | 36 lines of unreachable code to keep in step with the schema. | delete both. |
| O2 | low | `import/index.ts:200-216` | `writeRow` splices one positional array into two statements: `st.insert.run(id, ...args.slice(0,8), row.origin_ref, ...args.slice(8), now)`. Correct today (16 placeholders, 16 values). | It breaks silently, and off-by-one, the first time a column is added. | named parameters (`@title`, `@origin_ref`); better-sqlite3 supports them. |
| O3 | low | `src/lib/shell/cost-summary.ts:16` | `export { costForRfp }` is a pass-through; `app/rfps/[rfp_id]/layout.tsx:6` imports `costForRfp` from `@/lib/ai-gateway/cost` directly anyway. | One abstraction, one caller, two import paths for one function. | delete the re-export. |

**No invented or uncited claims in user-facing copy.** A grep over `src/app/**` and `src/components/**`
for numerals, `SOC 2|HIPAA|ISO 27001|HITRUST|PCI|FDCPA|Reg F|TCPA|NIST|FISMA`, and capability wording
returns only Tailwind percentages inside `components/ui/*`. "Transworld" appears nowhere in the UI
(only in two demo filenames and the skipped spike fixture). Copy is sentence case throughout.

## Seams verified OK

- **ingest → gateway.** `runInventory` builds `PackageInventoryInput` with `files[].content` as a real
  `UntrustedText` (`source_object_type: "package_item"`, the actual `package_item_id`, first 1,500 chars)
  and `portal_captures: []`; `packageInventoryAnalyzerTask.buildPrompt` passes exactly those segments to
  `userPrompt(structured, untrusted)` → `wrapUntrusted`. Filenames travel as trusted structured JSON, the
  excerpts fenced. Model output naming an unknown filename is ignored, never created (`inventory.ts:71-74`).
- **retrieve → gateway judge.** `rerankWithJudge` emits `kind: "score"` with `scale {min:1,max:5}` and five
  labels; `scoreCriteria` returns exactly `max-min+1` entries and `fromTypesafeScore` shifts TypeSafe's
  0-based level back by `min` (both unit-tested). Answers are matched by `id` (`c1..cN`), not by position;
  a missing or non-score answer becomes `score: null`. `descriptions` is choice-only and rerank sends none.
- **Rerank fallback.** All three degradation paths return `lexicalOrder(hits)` with `score: null`:
  no gateway (`rerank.ts:56`), judge throws (`:86`), zero usable answers (`:88`). Retrieval never depends on it.
- **Snapshot staleness.** `loadSnapshotSources` compares the frozen `content_hash` against the live row and
  sets `stale` / `missing` (`snapshot.ts:78-79`); a deleted item yields `missing: true` and an empty body
  rather than a throw. It is the only reader of a frozen set.
- **shell → ingest/gateway.** `loadDemoPackage(db, name, {correlation_id})`, `costForRfp(rfp_id, db)`,
  `costByProvider(db)`, `getTiers(db)`, `setTiers(tiers, db)` — every call site matches the signature, and
  `saveTiers` validates the provider against `AI_PROVIDER` and rejects an empty model id before writing.
- **Enum strings.** Every literal written to an enum column is a member of `enums.ts`: `trust_status`
  (`imported_unreviewed`, `archived`, `review_needed`, `reference_only`, `approved_with_conditions`),
  `content_type` via `kbContentType` (`fact`, `policy_or_control`, `narrative`), `actor_type`
  (`system`, `user`), `role_type` (`primary`, `contributor`), and every `LineOfBusiness` in
  `COLLECTION_TO_LOB` / `KB_LOB`.
- **Workflow events append-only.** No `update(workflow_events)` or `delete(workflow_events)` anywhere in
  `src`. `sequence` is `integer().primaryKey({autoIncrement: true})`, `event_id` is `notNull().unique()`,
  and both `uuid()` columns carry `$defaultFn`, so the spend-refusal insert at `spend.ts:108` (which omits
  `ai_run_id`) cannot fail a NOT NULL check.
- **Nothing sends.** No `fetch`, HTTP client, mail transport or Zoho write in `src` outside the AI SDK's own
  provider calls. `zoho_*` are columns only. The export tab is a placeholder that says nothing sends.
- **Keys.** Read lazily per call in `providers.ts`, never cached, never persisted (`settings.ts:8-9`), absent
  from every `ai_runs` field; the settings page renders presence booleans from `process.env` only.
- **Policy.** Every threshold and ceiling read goes through `@/config/policy` (`spend.ts:7`,
  `components/rfp/policy-table.tsx`); no duplicated literals. All 13 entries are `pending_approval`.
- **0- vs 1-based.** `columnLetter` 1-based, `lexical_rank`/`rank` 1-based, `chunks[].ordinal` 0-based
  (documented), exceljs `row.values` index = column number, `snippet(content_fts, 2, …)` = the `body`
  column. Consistent.
- **FTS query building.** `toFtsQuery` strips quoted phrases with `/"([^"]+)"/g` and re-quotes them after
  removing `"`; every other token is split on `[^a-z0-9]+` and individually quoted, so no FTS operator,
  `*`, `NEAR`, `:` or unbalanced quote from user text can reach the parser. Empty query returns `[]`.
- **Registry number parsing.** `leadingNumber("$60B+")` → `60e9` / `USD`; `"20+ sites, 10,000+ agents"`
  splits on `,\s+(?=[~+-]?\$?\d)` into two rows with units `sites` and `agents` and leaves the thousands
  separator alone; a date-shaped value ("Jan 1, 2026") fails the per-segment regex and falls through to one row.
- **Responsive header mapping.** Columns resolve by lowercased header name (`COLUMNS`), pre-header title
  rows are skipped until a row maps `id` (`responsive.ts:86`), and rows with no id are dropped.
  `mapHeader` / `toRecord` are exported and covered by the header-order-independence test.
- **Questionnaire layout.** Header-keyword pass runs first and excludes the yes/no column from the answer
  pick (`xlsx.ts:122-124`); merged section headings (answer text identical to question text) are dropped
  from `question_rows`; sheets with no plausible header and no id-like column return `null`, so cover tabs
  are skipped. The fallback path is the weak spot — see C5.
- **STATUS.md's open item is closed.** `import.test.ts` "imports every source, keeps imported rows
  unreviewed, and is idempotent" now passes.

## Gates

| gate | result |
|---|---|
| `npm test` | **pass** — 13 files passed, 1 skipped; 55 tests passed, 2 skipped. 3.83 s. The skip is `gateway.live.test.ts` (`describe.skipIf(!process.env.RUN_LIVE)`), the two-provider live check. |
| `npm run typecheck` | **pass** — `tsc --noEmit`, no output. |
| `npx eslint src` | **pass** — no output. |
| `npm run build` | not run (coordinator owns it). |
| provider self-checks | not run (instructed). |

Counts: 1 blocker, 5 high, 12 medium, 12 low (30 findings).

---

## Coordinator disposition (2026-09-21 23:00)

Fixed in commit "fix: day-1 review": H1 (importer never grants an approved status; KB external-safe+verified -> review_needed), H2 (rerun never rewrites trust_status), H3 (`src/lib/domain/trust.ts` `promoteContentItem` is the only trust writer: ledger + status + event in one transaction, human actor required), S1 (snapshot id scoped by rfp_id + requirement_id), C1 (deadline interpreted in the typed IANA zone, UTC fallback with the label kept), C2 (unparseable Used Count keeps the Responsive value).

Also fixed (commit "fix: day-1 review mediums"): S2 (actor conventions in AGENTS.md), S3 (`WORKFLOW_EVENT_TYPES` list in enums.ts), C6 (demo load idempotent by rfp_name), C3 (library entries without an id skipped), R2 (TypeSafe runs excluded from provider ceilings), R3 (unpriced model refused by the ceiling check).

Logged for Wednesday, assigned to module owners: R1 (fencing lives in tasks/shared.ts by design; gateway contract comment to be reworded), R5 (registry comparator + overlay supersedes; governance module), C4 (formula cells: keep formula text per WO; export module must write values), C5 (blanking guard; keep), H4/H5 and all lows. Original text of the earlier disposition: H4 (`human_confirmed` from GenerateOptions or documented as living on the row), H5 (inventory model output as suggestions; submission checklist reads human-confirmed rows only), and all medium and low rows above. Each module builder on Wednesday gets the rows that touch its seam.
