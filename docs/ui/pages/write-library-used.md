# Write › Library used

`/rfps/[id]/write/library` · Wave 2 · New (no page today)

**Wave 1.** Not built. The drafting page's per-answer source list is the only view of cited items.
**Wave 2.** New folder `/rfps/[id]/write/library`. No redirect needed.

## Job
List every library item this RFP's answers cite, with its trust status, so weak sources get sent for review before submission.

## Users and the act it leads to
Nikki before final QA; writers while drafting. Act: select unreviewed or stale items and send them for review in bulk (creates review requests in the library's Review center). IA call 2: the library and the RFP feed each other here.

## Layout
```
+--------+--------------------------------------------------------------+-----------------------+
| rail   | RFPs / SGI RFP 26-26 / Write / Library used            ⌘K   |                       |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Pursue · White glove           |
|        | Package Decide [Write] Submit Activity                      | evidence 400          |
|        | [Answers] [SME questions 1] [Library used] [Facts registry] | item: Describe your   |
|        |--------------------------------------------------------------| authentication and...|
|        | 6 items cited by 1 answer (4.01 v2) · 0 approved · 6 unrev.  | Unreviewed · no owner|
|        | Trust v  Topic v  Owner v  / Find   [Send 6 for review]      | body, first 200 chars|
|        |--------------------------------------------------------------| used in 1 RFP        |
|        | [x] Item                        | Trust        | Cited by | Owner  | Reviewed |       |
|        | [x] Describe your authenticat...| ◌ Unreviewed | 4.01     | None   | Never    |       |
|        | [x] TSI Canada - How does you...| ◌ Unreviewed | 4.01     | None   | Never    |       |
|        | [x] Is appropriate segregatio...| ◌ Unreviewed | 4.01     | None   | Never    |       |
|        | [x] ARM - Describe your identi..| ◌ Unreviewed | 4.01     | None   | Never    |       |
+--------+--------------------------------------------------------------+-----------------------+
```
- Title row facts: item count, answer count, roll-up by trust.
- Toolbar: `FacetFilter` for trust, topic, owner; bulk action on the right.
- Table: `DataTable` with row selection; row click opens `?ev=item:<content_item_id>`.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Facts line | `PageHeader` | new | union of `response_items.source_content_item_ids` for the RFP's current versions (`currentVersion()`); `content_items.trust_status` | "0 approved" counts approved_trusted + approved_with_conditions |
| Header | Trust roll-up | `VerdictRollup` | new | same | Fixed order, zeros hidden |
| Toolbar | Filters | `FacetFilter` x3 | new | `trust_status`, `domain_tags`, `owner_id` | URL-synced |
| Toolbar | Send N for review | `Button` primary → `Sheet` | new | creates one `content_change_proposals` row per item (proposed, not in schema), `change_type = review`, `trigger_type = rfp_use` | Disabled state never shown; with no selection the button reads "Select items to send" as text |
| Table | Select | `Checkbox` | new | row selection | Header checkbox selects filtered rows |
| Table | Item | title + first line | new | `content_items.title`, `content_type`, `version` | Truncate; mono id in tooltip |
| Table | Trust | `GovernanceChip` | new | `trust_status` | Words from DESIGN table: "Unreviewed", "Needs review", "Approved", "Approved with conditions", "Stale" |
| Table | Cited by | mono labels | new | `requirements.source_label` for each citing answer | Each label links to Answers `?q=<requirement_id>` |
| Table | Pinned version | text | new | `retrieval_snapshots` pinned `content_hash` vs `content_items.content_hash` | "Changed since cited" with `rotate-ccw-clock` when the hashes differ (unverified family) |
| Table | Owner | `Avatar` + name | new | `owner_id` → `people.name`; else suggested owner from `governance_rules` (proposed) by topic | Suggested owner dashed with "suggested"; "None" when no rule matches |
| Table | Last reviewed | date | new | `last_reviewed_at` | "Never" in `text-tertiary` |
| Table | Required reviewer | text | new | `governance_rules` match (proposed): e.g. topic information_security → "Security (Andrew Budish)" | Shows why review is required |
| Sheet | Send for review | `HumanActForm` in `Sheet` | new | per item: reviewer (`Combobox` over `people`, prefilled suggestion dashed), due date (`Calendar`), note | One row per selected item; button "Send 6 for review". Creates review requests; sends nothing (rule 8) |
| Panel | Library card | `LibraryCard` in `EvidencePanel` kind `item` | new | `content_items`, `usage_count` | "Open in library" link to `/content/[id]` |

## States
| State | What renders |
|---|---|
| Empty | "No answer cites a library item yet. Draft answers in Answers." with a link |
| Loading | Table skeleton |
| AI job running | Not applicable; no model runs here |
| Error | Send failed: sheet error text naming the items that didn't send; the rest succeed |
| Partial data | Item deleted or superseded since citing: row reads "Superseded" (out of circulation) with a link to the replacement |
| All approved | Header line "Every cited item is approved." and the bulk button hides |
| Already requested | Row shows `StatePill` "Review requested, due Sep 29" and is excluded from select-all |
| Permission-limited | Viewer sees the table; bulk action reads "Nikki Parker sends items for review" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row |
| X | Toggle row selection |
| Shift+X | Select all filtered |
| Enter | Open item in the evidence panel |
| S | Open "Send for review" with the selection |
| ⌘↵ | Submit the open sheet |
| / | Find |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Content promotion to trusted (rule 12) is deferred to the Review center (content-review.md). This page only requests review; it never changes `trust_status`. The send sheet follows the `HumanActForm` shape so the request carries an actor ("Records as Nikki Parker") and a reason.

## Copy
- Sub-nav label: "Library used". Button: "Send 6 for review" (count live). Sheet title: "Send for review".
- Help: "Reviewers get a card in the Review center. Nothing is emailed."
- Toast: "6 items sent for review as Nikki Parker."

## Open questions
- Demo data: SGI 4.01 v2 is approved while all 6 items it cites are `imported_unreviewed`. That's the story this page tells; confirm the demo script wants it told here.
- Is "send for review" a `content_change_proposals` row or a separate `review_requests` table (proposed)? sme-packet.md needs the same answer.
