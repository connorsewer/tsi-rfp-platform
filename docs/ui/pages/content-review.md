# Review center

> **As built (D-049, 2026-09-24).** Views are All, Sent back and Not reviewed yet. All is sent back or stale entries, then every usable unreviewed answer (not folded, not empty or see attached), in review order: the used-three-times list, then use, then recent use. This answers the second open question below: yes, first reviews are included. The card shows the seven questions, the cleanup flags with a link to the entry and the words; no diff yet (no proposals table). Six decisions with keys 1 to 6: Approve as trusted, Approve with conditions, Return to review, Reference only, Retire (archived), Reject. N focuses the note, ⌘↵ records and opens the next entry ("Record and next"), J and K move. Undo on the toast for 10 s writes a reversing ledger row. D-059: the entry's words carry Edit (E), the same editor as the entry's page, with bold, italic and lists; saving writes the next version before the decision. Mine, the topic, LOB and trigger filters and the second approver wait on domain owners and governance rules.

`/content/review` · Wave 2 · New (rail: Library › Review, count 122)

## Job
Let a content owner or custodian decide, one card at a time, whether a library item or a proposed change is fit to reuse, and record that decision as the only path to a trusted status.

## Users and the act it leads to
Content owners (54 SMEs, occasional, often from an email link to one card) and custodians (Nikki, Connor, Joanna, Neil) clearing the queue in batches. Acts, four buttons (design doc section 7): approve, approve with conditions, return with a note, deprecate. Each calls `promoteContentItem` (the only writer of `trust_status`) or records a return.

## Layout
List-detail: a queue of cards on the left, one card open on the right. Cards, not documents.
```
+--------+-----------------------------+----------------------------------------------------------+
| rail   | Library / Review                                                              ⌘K       |
| LIBRARY|-----------------------------+----------------------------------------------------------|
|  Libr. | Review          122 waiting | Governance and approval gates                v1        |
| >Review| [Mine 0][All 122][Stale 0]  | ◌ Needs review · Corporate, all LOBs · compliance,       |
|  Inbox | Topic v  LOB v  Trigger v   | attachments and certifications · Owner: none             |
|        |-----------------------------| Why review fired: topic compliance → Compliance          |
|        | ● Governance and approval   |----------------------------------------------------------|
|        |   gates · compliance        | Current approved text     | Proposed text                 |
|        |   Needs review · no owner   | (none: first review)      | <body, reading 15/24>         |
|        |   Company overview          |                           |                               |
|        |   finance, pricing · none   |----------------------------------------------------------|
|        |   Diversity, supplier div.  | Sources [1] [2] · Applicability · Recent usage: 0 RFPs   |
|        |   History and milestones    |----------------------------------------------------------|
|        |                             | Your decision                              (HumanActForm)|
|        |                             | ( ) Approve ( ) Approve with conditions                  |
|        |                             | ( ) Return with a note ( ) Deprecate                     |
|        |                             | Note / conditions [                                   ]  |
|        | queue 360                   | Records as Nikki Parker        [Record review ⌘↵]       |
+--------+-----------------------------+----------------------------------------------------------+
```
- Queue: `Item` list, filtered to the viewer's (topic, LOB) ownership by default ("Mine"). Custodians default to "All".
- Card: header answers "can I use this, for whom, who approved it, what proves it, when was it checked"; then `DiffView` of current approved text against proposed text; then sources, applicability, usage; then the decision form.
- Evidence panel opens a source (`?ev=chunk:` or `?ev=item:`) beside the card.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Queue | Views | `ToggleGroup` | new | Mine: `domain_owners` rows for the viewer matched to `domain_tags`, `line_of_business_tags`; All: `trust_status in (review_needed, stale)` plus open proposals; Stale | Counts per view |
| Queue | Filters | `FacetFilter` | new | topic, LOB, trigger (`content_change_proposals.trigger_type`, proposed) | |
| Queue | Row | `Item` + `GovernanceChip` | new | `content_items.title`, `trust_status`, `domain_tags`, `owner_id` | "Needs review", "Stale" chips; row `mine` dot when the viewer is the required reviewer |
| Card | Header | title, `GovernanceChip`, Tags, `Avatar` | new | `trust_status`, `version`, LOB and topic tags, `owner_id`, `approver_id`, `last_reviewed_at`, `usage_conditions` | "Owner: none" today for all 3,520 |
| Card | Why review fired | text | new | `governance_rules` (proposed) match, or proposal `trigger_type` | e.g. "Topic information_security → Security (Andrew Budish)" |
| Card | Diff | `DiffView` | new | current: latest approved `content_versions.body` (proposed); proposed: `content_change_proposals.proposed_content` (proposed) or current body on a first review | Two columns, word-level, underline and strike as well as color |
| Card | Sources | `CitationRef` list | new | `source_references` for the item | Opens the panel |
| Card | Applicability | definition list | new | `applicability` (proposed column): approved_for, prohibited_for, conditions | Shows "Not set" until the column exists |
| Card | Recent usage | list | new | `response_items` citing the item (`source_content_item_ids`), edited-or-not per use | "Used in 1 RFP: SGI 4.01, edited" |
| Card | Record review | `HumanActForm` inline | new | approve → `promoteContentItem({to: approved_trusted})`; with conditions → `to: approved_with_conditions` + `usage_conditions`; return → proposal status `returned` + note, trust unchanged; deprecate → `to: archived` or `superseded` (pick) | Writes `verification_ledger` + `workflow_events` (`content.trust_status_changed`) in one transaction |
| Card | Required second approver | line + `Combobox` | new | `governance_rules.required_reviewer_role` (proposed) | Approve is refused until the named role's person records too; the card says who |
| Card | Next card | auto-advance | new | | After a record, the next card opens; toast with Undo for 10 s (Undo writes a reversing ledger row) |

## States
| State | What renders |
|---|---|
| Empty (Mine) | "Nothing waiting for you." with "See all 122" |
| Empty (All) | "The review queue is clear." |
| Loading | Queue skeleton; card skeleton |
| AI job running | Not applicable for the decision; a pending Jev conflict check on a proposal shows `JobStatus` "Checking against the registry" in the card header |
| Error | Record refused by `promoteContentItem`: form error text; "A human actor is required" never appears because the actor line is always set |
| Partial data | No sources: "No source on file. Approving without one needs a note." (note becomes required). No owner: suggested owner dashed |
| Second approver pending | Chip "Approved by Nikki Parker, waiting on Compliance" (supports family, dashed until complete) |
| Opened from email | Single-card mode: queue collapsed, "Back to the queue" link, comfortable density |
| Permission-limited | Non-owners see the card read-only with "Andrew Budish reviews security content" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous card |
| 1 / 2 / 3 / 4 | Pick approve, with conditions, return, deprecate |
| N | Focus the note |
| ⌘↵ | Record review |
| ⌘Z | Undo the last record (while the toast shows) |
| / | Filter queue |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Content promotion to trusted (rule 12). `HumanActForm`: evidence summary is the card (diff, sources, why review fired); no option preselected; note required for return, deprecate and approve with conditions (conditions text), and for approve when there are no sources; actor line "Records as Nikki Parker"; button "Record review" whose label follows the pick ("Approve item", "Approve with conditions", "Return with note", "Deprecate item"). When a Jev check suggests a verdict (e.g. "conflicts with the registry"), it shows dashed with "suggested", and approving against it reveals an override reason.

## Copy
- Title "Review". Views "Mine", "All", "Stale".
- Buttons: "Approve item", "Approve with conditions", "Return with note", "Deprecate item".
- Conditions help: "Write the condition the drafter will see, e.g. 'Confirm license list with Compliance before use.'"
- Toast: "Approved as Nikki Parker. Undo".

## Open questions
- Deprecate maps to which trust status: `archived`, `superseded` (needs a replacement id) or `rejected`? The design doc lists all three as exits.
- With 3,363 items `imported_unreviewed`, does "All" include them, or only `review_needed` (122) and `stale`? This spec assumes the latter.
