# Package stage

Package › Files, Fields, Requirements · Wave 2 · Replaces `/rfps/[id]/package`, `/extraction`, `/requirements`

**Wave 1.** Routes stay at `/package`, `/extraction`, `/requirements`. Only the shared `RfpHeader` + `StageBar` change: all three light Package, and the `SubNav` (Files · Fields · Requirements) links the existing routes. Page bodies are untouched.
**Wave 2.** Folders move to `/rfps/[id]/package`, `/package/fields`, `/package/requirements`. `redirect()` stubs stay at `/extraction` and `/requirements` (preserving `?kind=`, `?mandatory=`). Page bodies are rebuilt per this spec.

## Job
Get the package complete and attested, confirm what it says about itself, and settle every gate, each with a citation one click away.

## Users and the act it leads to
Nikki, in the first days of every RFP. Acts: attest the package (unlocks extraction), confirm extracted fields, record gate dispositions.

## Layout
Requirements with the Gates filter on, a gate open in the side sheet and a citation in the evidence panel:
```
+--------+--------------------------------------------------------------+----------------------+
| rail   | RFPs / SGI RFP 26-26 / Package / Requirements          ⌘K   |                      |
|        | SGI RFP 26-26 Collections Services · Drafting · Oct 22 20:00 UTC (30 d) · White glove |
|        | [Package] Decide  Write  Submit  Activity                   | evidence 400         |
|        | [Files] [Fields 11 missing] [Requirements]                  | Appendix E Response  |
|        |-------------------------------------------------------------| Form Final.xlsx      |
|        | 84 requirements · 83 questions · 62 answer slots · 33 gates | Sheet 1, row 14      |
|        | [All 84][Gates 33][Artifacts 0]  Kind v  Mandatory v  / Find| "The proponent must  |
|        |-------------------------------------------------------------|  have a minimum of 5 |
|        | Label | Requirement                         | Kind | Gate  |  years..."           |
|        | 1.01  | Must have 5 years as a debt coll... | Q    |                              |
|        | 1.02  | Licensed for debt collection in a...| Q    | ◌ Unresolved (suggested)     |
|        | 1.03  | Accepts the terms in Schedule A ... | Q    | ◌ Conditional (suggested)    |
|        |-------------------------------------------------------------|                      |
|        | Gate sheet: 1.02 · Regulatory/compliance                     |                      |
|        | System suggests: Unresolved  ▮▮▮ High 0.82  [1] [2]         |                      |
|        | Disposition ( ) Pass ( ) Fail ( ) Exception approved ...    |                      |
|        | Rationale [                     ]  Records as Nikki Parker  |                      |
|        | [Record gate decision ⌘↵]                                |                      |
+--------+-------------------------------------------------------------+----------------------+
```
- Files: completeness line + attest form on the left, file `DataTable` on the right; "Show extracted text" moves to the evidence panel (`?ev=chunk:<package_item_id>:<locator>`).
- Fields: `DataTable` of 19 fields; confirm inline in the row's detail `Sheet`.
- Requirements: `DataTable` (84 rows at 36 px, no wrapping). Filters: `ToggleGroup` All / Gates / Artifacts plus `FacetFilter` for kind and mandatory level. A row opens its detail sheet; a gate row opens the gate form in the same sheet.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Files | Run inventory | `Button` secondary + `JobStatus` | `RunExtraction` with `inventory` | `inventory(rfp_id)` (AI-TASK-002) | "Run inventory again" once files exist |
| Files | Add files | `Button` secondary + `Dialog` | `components/package/add-files-dialog.tsx` | `addFiles` → `addFilesToRfp` (ingest/add-files.ts) → `addPackageItems`: files, optional note, added_by | An addendum after the RFP exists. Same name replaces the earlier file; D-524: each file has a Replaces menu (Signet guesses from names with version words taken out), also on the pencil and as Change after adding. The earlier file is kept, its Version says Replaced and its name cell says Replaced by “X”. Result lists new vs replaced and says to run inventory again; nothing runs on its own, lifecycle untouched. D-652: the result has Undo beside Done until Done is pressed: it takes every file of this press off the RFP (`package_files_remove`), and its toast has Undo (`package_files_remove_undo`) |
| Files | Remove from the list… | `Button` outline + `Dialog` | `components/package/take-off-dropped.tsx` | `takeOffDroppedAction` → `takeOffList` (extract/not-in-new-version.ts); toast Undo → `undoTakeOffAction` | D-524 PR 2. On the line about questions that come only from files Signet no longer reads. Says what is at stake and that nobody gets a message, then lists each row with its answer and open expert questions, approved first; a row with a gate is listed and stays. One act removes the others with their open expert questions. Rows wait under Removed on Requirements with Put back |
| Files | Not yet inventoried | status line, `info` icon, neutral | `package/page.tsx` | `packageChanges()`: `package_item.captured` events after the last `package.inventory_recorded` and `portal_checklist.attested` | "2 files arrived after the last inventory and aren't typed yet" and, if attested first, "Attest again once you've checked them" |
| Files | Completeness | `StatePill` + one line | `package/page.tsx` | `rfp_opportunities.package_completeness_state`, `canStartExtraction()` | Workflow state, so no governance hue (was red/amber `GovernanceChip`) |
| Files | Attestation record | solid chip with name | `package/page.tsx` | latest `portal_checklists` row: attested_by, attested_at, known_gaps, access_blockers | "Attested by nikki.parker on Sep 22" |
| Files | Attest the package | `HumanActForm` inline | `components/package/attest-form.tsx` | `attest`: portal_name, portal_url, 9 checks (`PORTAL_CHECK_LABELS`), package_complete, known_gaps, access_blockers, attested_by | Checkboxes start unchecked on a first attestation, prefilled from the last record after. Actor line replaces the "attested_by" input |
| Files | File table | `DataTable` | `package/page.tsx` | `package_items`: original_filename, document_type, version_status, required_for_response, page_count, size_bytes, source_type, checksum; chunk count from `document_chunks` | Text left, numbers right (AUDIT finding 3). SGI: 5 files |
| Files | Extracted text | `EvidencePanel` kind `chunk` | `LocatorFocus` | `document_chunks.text`, `locator_value` | Row action "Show text" replaces the inline `<details>` |
| Files | Suspected missing | list with `circle-dashed` | last `package.inventory_recorded` event | `metadata.suspected_missing` | Unverified family: it's the inventory's evidence reading |
| Fields | Run extraction | `Button` | `RunExtraction`, `AutoRefresh` | `startExtraction`, `isJobLive()` | Progress text "Reading the package, 40%"; replaces the "Last run" line |
| Fields | Field table | `DataTable` | `extraction/page.tsx` | `extracted_fields`: field_name, extracted_value / human_value, normalized_value, confidence, status, confirmed_by | Label words, not `submission_timezone` |
| Fields | Status | `GovernanceChip` | `STATUS_VERDICT` | `status` | found: supports, dashed "suggested"; human_confirmed: supports, solid with name; missing, ambiguous: unverified; conflicting: contradicts; not_applicable: out of circulation |
| Fields | Confidence | `ConfidenceMeter` | `ConfidenceBand` | `confidence` | |
| Fields | Citations | `CitationRef` | `Citation` | `source_references` by `source_reference_ids` | Opens the panel instead of navigating to Files |
| Fields | Confirm value | `HumanActForm` in row `Sheet` | `components/extract/confirm-form.tsx` | `confirmExtractedField`: extracted_field_id, human_value, confirmed_by | Suggested value shown beside an empty input; "Use suggested value" fills it |
| Reqs | Filters | `ToggleGroup` + `FacetFilter` | `FilterChips` | `?kind=`, `?mandatory=`, `?filter=gates|artifacts` | One filter pattern (AUDIT: three styles today) |
| Reqs | Table | `DataTable` | `requirements/page.tsx` | `requirements`: source_label (mono), answer_slot, requirement_text, kind, mandatory_level, response_type, category, character_limit, parent_requirement_id | Mandatory level is a Tag, not red/green |
| Reqs | Gate column | `GovernanceChip` dashed "suggested", or solid with name | `CLASSIFICATION_VERDICT`, `DISPOSITION_VERDICT` | `requirement_gates.system_classification`, `final_disposition`, `decided_by` | Solid chip replaces the suggestion once decided |
| Gate sheet | Record gate decision | `HumanActForm` in `Sheet` | `components/extract/gate-form.tsx` | `recordGateDisposition`: gate_id, final_disposition, notes, decided_by | `RadioGroup`, no default (today defaults to current value). Rationale required |
| Gate sheet | Evidence summary | text + `CitationRef` + `ConfidenceMeter` | requirements page gates list | `system_rationale`, `gate_category`, `confidence`, citations | |
| Gate sheet | Propose a fact (D-194 3e) | link standing alone, then a form | `components/extract/propose-fact.tsx` | `proposeFactAction` (`fact_propose`): gate_id, statement, holder, said_by | Only on a certification, insurance, licensing, security, compliance, privacy or auditing gate the system reads as unresolved or likely fail and nobody has decided (`proposable()`). What's true; What holds it (TSI, a TSI platform or system, a vendor or partner; no default); Who said so (optional); "Proposed as" above "Send for confirmation". Waits on Facts under Proposed facts for a super admin to add |
| Reqs | Artifacts | rows under the Artifacts filter | submission artifacts panel | `required_artifacts`: name, provided, citations | SGI has 0; empty copy below |

## States
| State | What renders |
|---|---|
| Empty (Files) | "No files yet. Load the demo packages from Settings, or convert an intake item that carries files." |
| Empty (Fields) | "Nothing extracted yet. Attest the package, then run extraction." Run extraction disabled with the reason as text, not a disabled button: "Extraction starts after the package is attested." |
| Empty (Requirements) | "No requirements yet. Run extraction on Fields." |
| Loading | Table skeletons; header and stage bar render first |
| AI job running | `JobStatus` beside the action; rows land as the job writes them (existing `AutoRefresh`), no shimmer over existing rows |
| Error | Job error under the action in form-error style: "The inventory didn't run: <message>" |
| Partial data | SGI Fields: 11 of 19 missing, counted in the Fields segment ("Fields 11 missing"). No citation: "No citation" in `text-tertiary` |
| Locked | Extraction before attestation: explained in the empty state, not a disabled button |
| Permission-limited | Read-only viewers see chips and records; forms become "Nikki Parker attests the package" / "decides this gate" lines |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row |
| Enter | Open row sheet (field confirm, requirement or gate) |
| G | Toggle the Gates filter |
| 1 to 6 | Pick a gate disposition in the open sheet |
| E | Edit the confirmed value in the open field sheet |
| ⌘↵ | Submit the open form |
| / | Focus find |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Gate dispositions of `exception_approved` or `equivalent_control_accepted` on legal, contractual, compliance, certification or security gates (SGI: 17 security, 3 geography/compliance, 1 regulatory/compliance, 1 certification) are "legal exceptions" and "high-risk compliance and certification claims". The sheet uses `HumanActForm`: suggestion dashed and never preselected, required rationale, "Records as Nikki Parker", button "Record gate decision", and an override reason when the disposition differs from the suggestion (e.g. suggested unresolved, recorded pass). Attestation and field confirmation use the same form shape though they aren't on rule 12.

## Copy
- Buttons: "Run inventory", "Run extraction", "Attest this package", "Confirm value", "Record gate decision", "Show text".
- Completeness line: "Extraction can start." / "Extraction starts after a person attests the package."
- Artifacts empty: "No artifact named yet. Signed forms and pricing sheets appear here once the instructions name them."
- Gate help: "The system suggests. A person decides, with a reason."

## Open questions
- `recordGateDisposition` accepts empty notes today; the spec makes rationale required. Confirm the action should refuse empty notes.
