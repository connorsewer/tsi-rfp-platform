# Work order: `ingest`

Owner: Opus builder subagent. Coordinator: Fable 5.1. Day: Tuesday. Vault source: WO-003 (file capture, checksum, lineage, portal checklist), P002 (inventory), BR-007, BR-008, BR-021, 05_AI/04 (strip active content). Plan: §2a stages 2–3, §3 rows 1 (Deep, P0) and "portal completeness checklist" (Thin, P1), §5 documents row, §5b rule 5.

## Read first
`src/lib/rules.ts`; `src/lib/domain/schema.ts` (tables `rfp_opportunities`, `package_items`, `document_chunks`, `portal_checklists`, `source_references`, `workflow_events`, `jobs`); `src/lib/domain/enums.ts`; `src/lib/ai-gateway/task-schemas.ts` (`PackageInventoryOutput`) and `contracts.ts` (`AiGateway.generate`; the gateway is being built in parallel, so code against the interface and use a stub in tests). Current docs via Context7 for `pdfjs-dist` v6 (Node usage, `getTextContent` per page), `mammoth` 1.x, `exceljs` 4.x.

## Demo packages (read-only; never modify)
Under `~/Documents/Claude Cowork/TSI Marketing/projects/2026-06_rfp-tool/source/nikki-provided/2026-09-22_onedrive/00 - 2026 RFPs/`:
- `Government/Saskatchewan Government Insurance/`: `Additional Documents.pdf` (9.7 MB, the solicitation material), `RFP-26-26 Appendix E - Response Form Final.xlsx` (four-tab questionnaire with TSI's answers), `Appendix B Pricing Form.docx`, `Appendix D Submission Form.pdf`, `TSI Canada Response ... .pdf` (TSI's final; reference only).
- `Healthcare/Unity Health/`: questionnaire `.xlsx` and TSI's response `.pdf`.
- `Healthcare/Denver Health/Final/`: response `.pdf` and `.docx`, attachments F (security questionnaire `.xlsx`), G, I. Ignore `~$` lock files.

## Deliver (under `src/lib/ingest/`)

1. `store.ts`: `addPackageItems(rfp_id, files: {path | buffer, original_filename, source_type, captured_by}[])`. Copies each file to `data/packages/<rfp_id>/<package_item_id>/<original_filename>` (original name preserved byte for byte), computes sha256, mime type by extension, size, inserts `package_items` (version_status `unknown` until inventory runs, `document_type` `unknown`), and appends a `workflow_events` row `package_item.captured` per file. Duplicate checksum inside the same RFP: keep both rows; when the filenames also match, set `supersedes_package_item_id` on the newer row and log `package_item.superseded`. Never delete.
2. `text/pdf.ts`: page-by-page text via `pdfjs-dist` (legacy Node build). One `document_chunks` row per page: `locator_type: page`, `locator_value: "page N"`. Preserve line breaks enough for table rows to stay on lines. Record `page_count` on the package item. Big PDFs (the 22 MB Denver response) run without loading everything into memory at once; cap at 600 pages and log if capped.
3. `text/docx.ts`: `mammoth` to HTML, then split into paragraphs and tables. Chunks: `paragraph` with `locator_value: "paragraph N"`; tables as `table` chunks with rows joined by ` | `, `locator_value: "table N"`. Strip scripts and active content (05_AI/04 control 5).
4. `text/xlsx.ts`: `exceljs`. One chunk per non-empty row: `locator_type: row`, `locator_value: "<sheet> row N"`, text = cells joined by ` | ` with the column letters (e.g. `B: Describe your... | C: <answer>`). Never evaluate formulas; store the formula text if present. Also export `questionnaireLayout(package_item_id)` returning, per sheet, the header row and a best guess of the question column and the answer column (first mostly-empty column to the right of the longest text column). The `export` module uses this for fill-in-place; keep it deterministic and testable.
5. `extract-text.ts`: `extractText(package_item_id)` dispatches by mime type, writes chunks, sets `text_extracted_at`, appends `workflow_events` `package_item.text_extracted` with chunk count. Idempotent: rerun deletes and rewrites that item's chunks.
6. `inventory.ts`: `runInventory(gateway, rfp_id, correlation_id)`. Builds the AI-TASK-002 input from the package items (filenames, sizes, page counts, first 1,500 chars of each item's text) and calls `gateway.generate`. Maps the output back by exact `original_filename`; unknown filenames in the output are ignored and logged. Updates `document_type`, `version_status`, `required_for_response`, `capture_completeness`, `ai_run_id`. Inserts one `source_references` row per item (`whole_document`). Writes `workflow_events` `package.inventory_recorded`. Never renames. The inventory output's `suspected_missing` goes into the portal checklist's `known_gaps` as suggestions.
7. `portal-checklist.ts`: `attestPackage(rfp_id, checklist, attested_by)` writes `portal_checklists`, sets `rfp_opportunities.package_completeness_state` by rule: any `access_blockers` -> `blocked_access`; `package_complete` true and all nine checks true -> `complete_attested`; `known_gaps` non-empty -> `incomplete_known`; else `incomplete_unknown`. Appends `portal_checklist.attested` and `package.completeness_changed`. The state can never be `complete_attested` without `attested_by` (BR-008). Also `canStartExtraction(rfp_id)`: true only when the state is `complete_attested`, `incomplete_known`, or `blocked_access` (state machine guard `package_state_in_complete_incomplete_known_or_blocked`).
8. `demo-load.ts`: `loadDemoPackage(name: "saskatchewan" | "unity" | "denver")` creates the `rfp_opportunities` row (names: "Saskatchewan Government Insurance RFP 26-26 Collections Services" / TSI_CANADA; "Unity Health Primary & Secondary Bad Debt RFP" / HCRCM; "Denver Health RFP No. 1190 AR Outsourcing" / HCRCM), adds the package files, extracts text. For Saskatchewan it also writes a blanked copy of Appendix E to `data/demo/appendix-e-blank.xlsx` (answer cells cleared; question cells and headers intact) and keeps the original answers in `data/demo/appendix-e-answers.json` keyed by `sheet!cell` for scoring later. The blanked copy is the package item; the original is not loaded as a package item. Do not include TSI's final response PDFs as package items (they're TSI's output, not the client's solicitation); load them with `source_type: manual_upload`, `version_status: reference`, `required_for_response: false`, `document_type: "tsi_prior_response"` so they show in the inventory as reference.
9. `selfcheck.ts`: `npx tsx src/lib/ingest/selfcheck.ts` loads all three demo packages into `data/rfp.sqlite`, runs inventory on Saskatchewan through the real gateway if `src/lib/ai-gateway/index.ts` exists and exports `gateway`, else with a deterministic stub; prints per package item: original filename, checksum prefix, mime, pages or rows, chunk count; prints the Appendix E layout guess (sheet, question column, answer column, row count) and confirms the blank copy has zero answer text.

## Tests (`src/lib/ingest/*.test.ts`, in-memory db, fixtures under `src/lib/ingest/__fixtures__/` that you generate in a `beforeAll` with installed deps only: a tiny DOCX with `docx`, a tiny XLSX with `exceljs`. No new dependencies. PDF parsing is covered by `selfcheck.ts` against the real demo files, not by a unit test.)
- Filenames preserved: `addPackageItems` stores the exact original name and the file on disk has the same bytes (checksum equal).
- XLSX chunks carry `sheet row N` locators; `questionnaireLayout` finds question and answer columns on a fixture with a filled question column and empty answer column.
- DOCX paragraphs and a table become chunks with locators.
- Inventory mapping ignores unknown filenames and never changes `original_filename`.
- Portal checklist state rule: four cases above; `complete_attested` impossible without `attested_by`.
- `canStartExtraction` false for `not_started` and `incomplete_unknown`.

## Do not
- Do not change a shared contract. Report the exact change if one is needed (likely candidates: a new `workflow_events.event_type` value is fine since it's free text; a new column is not).
- Do not rename, move, or write inside the demo data folder.
- Do not call any model directly; only through `gateway.generate`. Never OpenAI.
- Do not commit.

## Done when
`npm test`, `npm run typecheck`, `npx eslint src` pass; `selfcheck.ts` runs on the three packages; report lists files, chunk counts per package item, the Appendix E layout guess, anything skipped.
