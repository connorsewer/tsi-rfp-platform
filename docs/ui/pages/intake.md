# Intake

`/intake`, `/intake/[intake_event_id]` · Wave 2 (restyle) · Replaces the same routes

## Job
Turn everything that arrived (emails, portal notices, forwards) into a routed, parked, closed or converted item, each with a person's name and reason on it.

## Users and the act it leads to
Nikki and the RFP team, daily, in short bursts. The act: record an outcome for each item, or convert it into an RFP record. The classifier suggests; a person routes.

## Layout
List at `/intake`, list-detail at `/intake/[id]` (the list stays on the left so J/K walks the queue).
```
+--------+---------------------------+-------------------------------------------+--------------------+
| rail   | Intake / RE: RFP 26-26 Collections Services, Notice to Bidders   ⌘K   |                    |
|        +---------------------------+-------------------------------------------+ evidence 400       |
| Intake4| Intake        [New intake]| RE: RFP 26-26 ... Notice to Bidders       | chunk: message     |
|        | 5 items · 4 to classify   | Received Sep 21 · Portal notice · SGI     | "…Notice to        |
|        |---------------------------| [Not classified yet] [Possible duplicate] | Bidders No. 2…"    |
|        | ● RE: RFP 26-26 Notice... | [Run classifier]                           |                    |
|        |   SGI · Not classified    |-------------------------------------------|                    |
|        |   Unity Health bad debt.. | What the system read                       |                    |
|        |   Denver Health 1190 ...  |  Not classified yet. Run the classifier,   |                    |
|        |   5 collections trends..  |  or route it by hand.                      |                    |
|        |   SGI 26-26 notice  Conv. |-------------------------------------------|                    |
|        |                           | Record an outcome            (HumanActForm)|                    |
|        | list 360                  | ( ) Route  ( ) Park  ( ) Close, untracked  |                    |
|        |                           | ( ) Close, passed before Zoho              |                    |
|        |                           | Reason [                               ]   |                    |
|        |                           | Records as Nikki Parker [Record outcome ⌘↵]|                    |
|        |                           | or [Convert to RFP]                         |                    |
|        |                           |-------------------------------------------|                    |
|        |                           | Where it came from · Files held · Duplicates · Activity           |
+--------+---------------------------+-------------------------------------------+--------------------+
```
- List pane: `DataTable` compact variant at `/intake/[id]`; full-width `DataTable` at `/intake`.
- Detail: reading column (68ch) with why it came in, its files (open or download before converting; a watched notice's documents link to the portal), the system's reading, the outcome form, then a `Tabs` strip: Source, Duplicates, Activity.
- Evidence panel opens a citation from the classifier (`?ev=chunk:<intake_event_id>:<locator>`); the message itself is the source.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Title, facts line | `PageHeader` | `app/intake/page.tsx` | count of `intake_events`, count with `state = received` | Replaces the lede and the footer sentence |
| Header | Decide the oldest | `Button` primary (`components/intake/decide-oldest.tsx`) | `intakeList` | oldest open item by `received_datetime` | Opens it; with nothing waiting the press says so. X-14 |
| Header | New intake | `Button` secondary + `Dialog` | `components/intake/new-intake-dialog.tsx` | `createIntake`: subject, source_channel, source_name, sender_name, sender_email, portal_name, portal_url, notes, files | Keep every field; "How it arrived" is a `Select` |
| Header | Import emails | `Button` secondary + `Dialog` | `components/intake/mailbox-actions.tsx` | `importEmailFiles` → `importEmails` (lib/intake/mailbox/import.ts): .eml files, channel shared_mailbox or aggregator_email | Each email becomes an unclassified row: sender, subject, Date header as received, body as notes, attachments staged. Message-ID goes in `raw_message_reference`; a repeat is skipped as a duplicate. Result: imported, skipped, failed, each linked |
| Header | Check mailbox | `Button` secondary, same result `Dialog` | `mailbox-actions.tsx` | `checkMailbox` → `pullMailbox(configuredMailboxSource())` | Folder source reads `*.eml` from `MAILBOX_DIR` (default `data/mailbox/inbox`) and moves what it read to `processed/` beside it; failures stay. `MAILBOX_SOURCE=graph` selects the Graph seam, which reports "Connects after Entra access is granted" and names `MS_GRAPH_TENANT_ID`, `MS_GRAPH_CLIENT_ID`, `MS_GRAPH_CLIENT_SECRET`, `MS_GRAPH_MAILBOX` |
| Page | Classifier refused banner | inline alert, `circle-alert` icon, neutral | `classificationFailures()` | provider message | "Classification unavailable, review manually." Not amber: it's a job error, not a verdict |
| List | Received | date, tabular | `intake_events.received_datetime` | | Newest first, limit 50 as today |
| List | Subject + flags | text, "Demo data" Tag, `DuplicateFlag` | `components/intake/chips.tsx` | `subject_line`, `source_name = DEMO_SOURCE_NAME`, `duplicate_of_intake_event_id` | Truncate one line |
| List | Source | text + sender line | | `source_channel`, `sender_name` | |
| List | Classification | Tag, dashed, "suggested" | `ClassificationChip` | `classification` | Neutral hue; the classifier suggests, it isn't a verdict |
| List | Confidence | `ConfidenceMeter` | `ConfidenceBand` | `recommendation_confidence` | "Not scored" when the classifier failed |
| List | Suggested action | text | | `recommended_action` | |
| List | State | `StatePill` | | `state`; link to `converted_rfp_id` via `convertedRfpName()` | `mine` when `human_review_required` and not reviewed |
| List | Review | `StatePill` | `ReviewNeeded` | `review_outcome` | Column that was clipped at 1440 (AUDIT) now fits |
| Detail | Run classifier | `Button` secondary | `components/intake/review-form.tsx` | `classify(intake_event_id)` | Shows `JobStatus` "Classifying" while running |
| Detail | What the system read | reading text + `CitationRef` list | `app/intake/[id]/page.tsx` | `recommendation_rationale`; citations from the last `intake_event.classified` event metadata | Each citation opens the panel |
| Detail | Suggested action, LOB, human review | definition list | | `recommended_action`, `recommended_line_of_business`, `human_review_required` | Labelled "suggested" |
| Detail | Record an outcome | `HumanActForm` inline, `RadioGroup` | `ReviewForm` | `review`: review_outcome, reason, reviewed_by | No default outcome (today preselects "Deleted untracked"). Reason required for the two closing outcomes (`CLOSING`), optional otherwise |
| Detail | Convert to RFP | `Button` secondary → `Sheet` with `HumanActForm` | `ConvertDialog` | `convert`: rfp_name, issuer_name, solicitation_number, line_of_business, reason, converted_by | Prefilled from the system's reading and marked "suggested"; reason required |
| Tabs | Source | definition list | detail page | `sender_*`, `source_*`, `portal_*`, `intakeDetail().notes` | |
| Section | Files | link list | detail page | `intakeDetail().files` via `/intake/[id]/file/[checksum]`; `portalDocuments(intakeDetail().portal)` | Above the outcome so a person reads them before deciding. Staged files open in a tab (PDF, text, images) or download; portal documents open on the portal |
| Tabs | Duplicates | `Item` list | detail page | `duplicateCandidates()` | "Matched on subject, issuer inside 30 days and file checksum. No model involved." |
| Tabs | Activity | event list | detail page | `workflow_events` by `intake_event_id` | Event types as words, not `intake_event.classified` |

## States
| State | What renders |
|---|---|
| Empty | `seedIntakeQueue()` runs first, as today. If still empty: "Nothing in the queue. Record what arrived." with New intake |
| Loading | List skeleton rows; detail skeleton for the reading block only |
| AI job running | `JobStatus` "Classifying" beside Run classifier; the outcome form stays usable |
| Error | Classifier refused: banner plus "Not scored" in the row. Action errors: form error text under the button |
| Partial data | No rationale: "Not classified yet. Run the classifier, or route it by hand." No files on a watched notice: "<portal> didn't list any files with this notice. Open the notice to see what it has." Other items with no files show no Files section. |
| Already reviewed | Outcome shows as a solid chip with name and time; the form reopens behind "Change outcome" |
| Converted | Detail header shows a link to the RFP; form replaced by "Converted by Nikki Parker on Sep 22" |
| Permission-limited | Read-only: no form; line "Nikki Parker routes intake items" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous item (detail updates) |
| Enter | Open the selected item |
| 1 to 4 | Pick an outcome in the open form |
| C | Run classifier |
| V | Open Convert to RFP |
| N | New intake |
| ⌘↵ | Submit the open form |
| / | Focus the list filter |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
None of rule 12. Routing still uses the `HumanActForm` pattern because the page promises "a person confirms every routing": the classifier's suggestion shows dashed and labelled, no outcome is preselected, and the actor line replaces the free-text "Reviewed by" and "Converted by" inputs.

## Copy
- Title "Intake". Buttons: "New intake", "Run classifier", "Record outcome", "Convert to RFP", "Create the RFP".
- Outcomes: "Route to an owner", "Keep for later", "Close, not tracked", "Close, passed before Zoho".
- Help under reason: "Required when you close an item." / "Kept on the record with your name."
- Convert sheet title: "Convert to an RFP". Reason label: "Why this needs a record".

## Open questions
- Should "Route" pick an owner (Combobox) in the same form? `review` records the outcome but no recipient today.
