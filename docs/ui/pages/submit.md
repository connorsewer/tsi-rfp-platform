# Submit stage

Submit › Export, Checklist · Wave 2 · Replaces `/rfps/[id]/export` and `/rfps/[id]/submission`

**Wave 1.** Routes stay at `/export` and `/submission`; both light Submit in the shared `StageBar`, and the `SubNav` (Export · Checklist) links them. Only `RfpHeader` + `StageBar` change.
**Wave 2.** Folders move to `/rfps/[id]/submit` (Export) and `/submit/checklist` (checklist, authorization, receipt, outcome), with `redirect()` stubs at `/export` and `/submission`.

## Job
Produce the response files, check readiness, and record the three human acts around submission: who authorized it, proof it landed, and how it ended.

## Users and the act it leads to
Nikki in the final 48 hours, then once more at award. Acts: export Word, fill the questionnaire, write the Zoho CSV, authorize the submission, record the receipt, record the outcome, resolve an outcome mismatch. This app never submits (rule 8).

## Layout
Checklist with the authorization form:
```
+--------+--------------------------------------------------------------+-----------------------+
| rail   | RFPs / SGI RFP 26-26 / Submit / Checklist              ⌘K   |                       |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Pursue · White glove           |
|        | Package Decide Write [Submit] Activity                      | evidence 400          |
|        | [Export] [Checklist]                                        | event: export.docx_   |
|        |--------------------------------------------------------------| created · path · hash |
|        | Before you submit: 2 blocking items not met (7 checks)      |                       |
|        | (•) Not met   Every question is approved  82 of 83 open     |                       |
|        | (•) Not met   Required artifacts are provided   0 named     |                       |
|        | (•) Met       The package files are exported    Sep 22      |                       |
|        | (•) Not yet   A receipt is on the record                    |                       |
|        |--------------------------------------------------------------|                       |
|        | Authorize the submission                     (HumanActForm) |                       |
|        | Package v1 · sha256 3f9c…  Method ( ) Email ( ) Portal ...  |                       |
|        | Conditions (required: blocking items unmet) [           ]  |                       |
|        | Rationale [                                            ]    |                       |
|        | Records as Nikki Parker            [Authorize submission ⌘↵]|                       |
|        |--------------------------------------------------------------|                       |
|        | Record the receipt · Record the outcome (collapsed until due) |                      |
+--------+--------------------------------------------------------------+-----------------------+
```
- Export: three sections in one column (Word, Questionnaire fill, Zoho preview), each with its action, last file line and counts.
- Checklist: readiness list, then Authorize, Receipt, Outcome in order. Receipt's form appears only once an authorization exists (a receipt points at one); before that the card says so in one line and links to Authorize. The rail's blocker count links to the Blocking rows.
- Authorize names what it covers at the point of decision: each package file with its export time, under the package version typed in the form, then the fingerprint. With nothing exported it says so once, in the Records as line. While blocking checks are unmet, the form says its rule once, above Conditions ("9 checks are not met. To authorize anyway, write who agreed to submit without them, and how."), lists the checks by name as read-only evidence, leaves Conditions empty, and names the second field "Why submit without them" instead of "Why it's ready" (D-332, S-17).

**Past the deadline (cohesion pick D1, 10-26).** While the deadline is behind an open RFP, the Checklist leads with "Did this go out?": the past-deadline form Today holds (`PastDeadlineForm inline`). Record what happened waits behind the Undo toast as Today's does (rule 7), then the page refreshes. Its Record what happened is the page's one primary. The rail adds no link while the card leads the page (the card is the next act). A writer or viewer sees, in the card, who can answer it (super admins, as on Today). Its line says the deadline has passed without repeating it: the header says it on both clocks (D-053). Everything under it assumes the bid has not gone out, so it folds (D-332, S-16): Readiness, Submit checks, Authorize and Receipt sit under one quiet line that says where Signet's record stands ("Not authorized in Signet: 9 blocking checks not met." or "Authorized in Signet by …") and "Show the readiness list, authorization and receipt". Opening it shows the same sections in the same order, and a link to one of them opens it. There is no rail while the card leads, so on a phone the card is first (X-17); Authorize stays reachable for a bid that has not gone out. Debrief's empty outcome links to the same act with the header's words, "Did this go out?", instead of Authorize (S-18).

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Export | Download the review copy | `Button` + `JobStatus` | `ActionButton` | `runDocxExport` | In the "For the team" card, never "For the buyer" (D-581): every answer with words, approved or not, each marked; questions with no answer listed under "No answer yet" (D-565). The buyer's file is the branded proposal |
| Export | Last file line | definition list, mono path | `FileLine` | `lastEvent(db, rfp_id, "export.docx_created").metadata`: path, approved_count, not_yet_approved_count | "Open event" opens `?ev=event:<id>` |
| Export | Fill the questionnaire | `Select` + `Button` | `components/export/fill-form.tsx` | `runQuestionnaireFill`: package_item_id; options from `package_items` (questionnaire or .xlsx) | SGI: "RFP-26-26 Appendix E - Response Form Final.xlsx" |
| Export | Cells written, unslotted answers | two lists, mono | `CellList` | `export.xlsx_filled` metadata: cells, unslotted | |
| Export | Zoho preview | `DataTable` compact | export page | `zohoPreview(db, rfp_id)`: field, app_value, zoho_module, zoho_field, conflict_policy | "Zoho value: unknown, no connection in the demo" |
| Export | Write the CSV | `Button` secondary | `ActionButton` | `runZohoCsv` | Lands in `data/exports/<rfp_id>/`. Preview + CSV only (rule 8) |
| Checklist | Readiness items | list with `StatePill` | submission page | `submissionChecklist(db, rfp_id)`: key, label, detail, ok, blocking | "Met", "Not met", "Not yet" are neutral pills with `check` / `x` icons, plus a "Blocking" Tag. Readiness isn't an evidence verdict |
| Checklist | Authorize the submission | `HumanActForm` inline | `components/submission/forms.tsx` `AuthorizationForm` | `submitAuthorization`: authorized_by, submission_method, package_version, conditions | Method `RadioGroup` with no default (today defaults to the first extracted method). Conditions required when any blocking item is unmet |
| Checklist | Authorization record | solid chip with name + checksum | submission page | `latestAuthorization()`: authorized_by, submission_method, package_version, authorized_at, package_checksum, conditions | Mono checksum |
| Checklist | Record the receipt | `HumanActForm` inline | `ReceiptForm` | `submitReceipt`: submitted_by, submission_method, confirmation_type, confirmation_identifier, evidence_references | |
| Checklist | Receipt record | definition list | submission page | `latestReceipt()` | |
| Checklist | Record the outcome | `HumanActForm` inline | `OutcomeForm` | `submitOutcome`: confirmed_by, final_outcome, deal_status, rfp_disposition, outcome_reason, client_feedback | Final outcome `RadioGroup` with no default (today defaults to "unknown") |
| Checklist | Reconciliation | `GovernanceChip` | submission page | `outcome_records.reconciliation_status` | aligned: supports; mismatch: contradicts (two sources disagree); pending_confirmation: unverified |
| Checklist | Resolve the mismatch | `HumanActForm` inline, shown on mismatch | new | needs a new action writing `outcome_records.final_outcome`, `confirmed_by`, reason | Rule 12 "outcome mismatch resolution"; no form exists today |

## States
| State | What renders |
|---|---|
| Empty (Export) | "Nothing has been exported yet." under each action. No questionnaire: "No questionnaire in the package. Upload the response workbook on Package › Files." |
| Loading | Section skeletons |
| AI job running | Not applicable (exports don't call a model); file writes show `JobStatus` "Writing the document" |
| Error | Action error under its button: "The export didn't run: <message>" |
| Partial data | SGI now: "82 of 83 questions have no approved answer"; the Word export still includes the drafted ones and lists only questions with no answer under "No answer yet" |
| Unmet blocking items | Authorization form shows the unmet list as its evidence summary and requires conditions |
| Authorized | Record shown; form collapses to "Authorize again" (a new record, the old one kept) |
| Mismatch | Contradicts chip "Zoho and this record disagree" and the resolve form; nothing closes the RFP on its own |
| Permission-limited | Viewer sees records and files; forms become "Nikki Parker authorizes the submission" lines |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous section |
| X | Download the review copy |
| A | Focus Authorize the submission |
| ⌘↵ | Submit the open form |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Final submission authorization and outcome mismatch resolution (rule 12). Both use `HumanActForm`: evidence summary on top (unmet checklist items, package checksum; or the two disagreeing values), nothing preselected, required rationale (authorization gains a rationale field; today only conditions exist), "Records as Nikki Parker", buttons "Authorize submission" and "Resolve outcome mismatch". Authorizing over unmet blocking items requires conditions, and the conditions stay on the record.

## Copy
- Buttons: "Download the review copy", "Fill the questionnaire", "Write the CSV", "Authorize submission", "Record receipt", "Record outcome", "Resolve outcome mismatch".
- Authorization help: "Nothing is sent. This records who said go, for this exact package."
- Receipt help: "Capture the proof from wherever the person actually submitted."
- Mismatch help: "Zoho says <deal_status>. This record says <rfp_disposition>. Pick the final outcome and say why."

## Open questions
- Outcome mismatch resolution has no server action; `submitOutcome` records both values and computes the status. Add `resolveOutcomeMismatch`, or reuse `submitOutcome` with a required reason when a mismatch exists?
- `submission_authorizations` has no rationale column. Store it in `conditions` or add a column?
