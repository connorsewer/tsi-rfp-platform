# Content detail

`/content/[id]` · Wave 1 (Content, Evidence, Usage, Reviews tabs; review act) · Wave 2 (Tiptap body, Versions diff, Related, send-for-review routing) · New page. Library design §7 "Content detail".

## Job
Answer, in one glance, whether this item can be used, for whom, who approved it and what proves it, and let a named person change its trust.

## Users and the act it leads to
Custodians and owners review and promote; writers read and reuse; SMEs arrive here from a review link in Wave 2 (the SME packet is the phone path). The act is **record a trust decision** (approve as trusted, approve with conditions, return to review, mark reference only, reject), through `promoteContentItem`, the only trust writer.

## Layout

```
┌ rail ┬ top bar: Library › ARM Describe security and confidentiality … ─────────── ⌘K ┐
│      ├ header ────────────────────────────────────────────────────────────────────────┤
│      │ ◌ Unreviewed  Atomic answer · Info security · Other LOB                         │
│      │ ARM Describe security and confidentiality of account information.              │
│      │ ┌ Can I use it? ──┬ For whom ──────┬ Approved by ──┬ Proof ──┬ Checked ─┬ Replaced by ┬ Must also review ┐
│      │ │ Not yet: unrev. │ Other LOB, any │ Nobody yet    │ 0 sources│ Never    │ Nothing     │ Security (rule)  │
│      │ └─────────────────┴────────────────┴───────────────┴──────────┴──────────┴─────────────┴──────────────────┘
│      │ [Content] [Evidence 0] [Usage 74] [Reviews 0] [Versions 1] [Related]      [Record trust decision] [⋯] │
│      ├ body (reading column 68ch) ─────────────────────────┬ side (320) ───────────────┤
│      │ Answer body 15/24                                    │ Owner: No owner yet [Assign]│
│      │ …                                                    │ Review cadence: not set     │
│      │ Short answer (when present)                          │ Next review: not set        │
│      │ Applicability (Wave 2): approved for / prohibited /  │ Origin: Responsive export   │
│      │   conditions                                         │ Responsive ID, updated      │
│      │                                                      │ Hash, version, length       │
└──────┴──────────────────────────────────────────────────────┴─────────────────────────────┘
```

The seven-question strip answers the library design's "one glance" test. Tabs hold the rest. The side column carries the governance metadata.

## Elements

| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Trust chip, facts | `GovernanceChip`, tags | custom | `content_items.trust_status, content_type, domain_tags, line_of_business_tags` | |
| Header | Title | `title` | | `content_items.title` | Wraps to two lines, then truncates with a tooltip |
| Header | Seven-question strip | plain grid on `surface` | custom | Can I use it (trust + `usage_conditions`), For whom (LOB, entity when present), Approved by (`approver_id` + `last_reviewed_at`), Proof (count of `source_references` where `source_object_type` = content_item target, else "0 sources"), Checked (`last_reviewed_at`), Replaced by (supersede lineage, Wave 2), Must also review (`governance_rules` match, Wave 2; Wave 1 derives from topic per library design §5 table) | Every cell says a sentence, not a code. "Not yet: unreviewed", "Nobody yet" |
| Header | Tabs | `tabs` line | shadcn | `?tab=` | Content, Evidence (count), Usage (count), Reviews (count), Versions (count, Wave 2), Related (Wave 2) |
| Header | Record trust decision | `HumanActForm` in `sheet` | custom | `promoteContentItem` via a new server action `recordTrustDecision` in `src/app/content/[id]/actions.ts` | Primary. Choice is a `radio-group` with no default: Approve as trusted, Approve with conditions (conditions text required), Return to review (note required), Reference only, Reject (reason required). Shows the current trust and the history count above. "Records as Nikki Parker". Button label follows the choice ("Approve as trusted") |
| Header | More menu | `dropdown-menu` | shadcn | | Copy link, Export this item (DOCX in Wave 2), Set review cadence (Wave 2), Send for review (Wave 2) |
| Content tab | Body | reading text | | `content_text_or_reference` | Wave 1 renders plain text with paragraph breaks; Wave 2 Tiptap read and edit, every save a version |
| Content tab | Short answer, applicability | plain blocks | | proposed columns `short_answer`, `applicability` (library design §3) | Hidden until the columns exist; never shown empty |
| Evidence tab | Source list | `LibraryCard` / chunk rows | custom | `source_references` for the item | Each opens the evidence panel. Empty: "No sources recorded. Imported answers carry none until an owner adds them." |
| Usage tab | RFPs that used it | `DataTable` | custom | `retrieval_snapshots.source_set` containing the id, joined to `response_items` that cite it, plus `usage_count` from Responsive | Columns: RFP, requirement label, cited or frozen only, answer edited after (yes/no), date. Plus the historical Responsive count line: "Used 74 times before this tool" |
| Reviews tab | Ledger | list | custom | `verification_ledger` rows for the item | from → to, actor, note, time, as solid named chips |
| Side | Owner | `combobox` | shadcn | `content_items.owner_id`, `people` | Assign is a recorded act (actor, time) but not a trust change |
| Side | Dates (D-257) | key-value | | Last used (D-256 `Used.last`), Created (Responsive `created_date`, else the day written in Signet; an import without one says "Not recorded" and when it was imported), Last reviewed (`last_reviewed_at`), Last updated (later of Responsive `responsive_updated` and the latest non-import version) | Missing dates say what is missing |
| Side | Governance facts | key-value | | `review_cadence`, `next_review_due_at`, `origin`, `origin_ref`, `metadata` (Responsive fields), `version`, `content_hash` | Hash and ids in mono |

## States

| State | What renders |
|---|---|
| Not found | `not-found.tsx`: "No library item with this id." Link to Library |
| Loading | Header skeleton; body skeleton lines |
| AI job running | Wave 2 machine curation on this item: a `JobStatus` line in the header ("Checking for duplicates") |
| Error | Inline under the failed control; trust decision errors keep the sheet open with the form values |
| Partial data | Every missing governance field says what's missing ("No owner yet", "Review cadence not set") |
| Permission-limited | Viewers see everything; the trust button reads "Custodians record trust decisions" |
| Decision recorded | Sheet closes, chip crossfades to the new state (solid, with the actor), Reviews tab count increments, toast "Approved as trusted as Nikki Parker" |

## Keyboard

| Key | Does |
|---|---|
| T | Open Record trust decision |
| 1 to 6 | Switch tabs |
| ⌘↵ | Submit the open form |
| ⌘\ | Evidence panel |
| Esc | Close the sheet (asks when the form has text) |

## Always-human rule
Content promotion to trusted (rule 12). The only path is the Record trust decision form: no default choice, a required note for anything but a plain approval, the actor line, and `promoteContentItem` writing the ledger row, the status and the event in one transaction. The UI never offers bulk promotion and never infers trust from usage.

## Copy
Strip labels: "Can I use it?", "For whom", "Approved by", "Proof", "Checked", "Replaced by", "Must also review". Primary button: "Record trust decision". Form choices: "Approve as trusted", "Approve with conditions", "Return to review", "Reference only", "Reject". Note label: "Why (saved with your name)".

## Open questions
- "Proof" for imported Responsive answers is empty by design today; decide whether the Responsive "used in projects" field counts as proof or only as usage.
