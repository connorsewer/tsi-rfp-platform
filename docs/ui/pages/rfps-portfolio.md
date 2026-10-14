# RFPs portfolio

`/rfps` · Wave 2 (restyle) · Replaces `/rfps` (`RfpTable`) and the table half of `/work` (`CommandCenterTable`, views, handoff card, Add RFP). Today takes the queue half of `/work` in Wave 1.

## Job
Show every RFP in priority order so anyone can answer where it is, who owns it, what's next and what's blocked without opening it.

## Users and the act it leads to
Leadership (read-only, lands here, weekly), Nikki (daily glance), a backup person picking up an RFP. Acts: open an RFP, copy a handoff card, assign an owner, add an RFP by hand.

## Layout
```
+--------+--------------------------------------------------------------------------------------+
| rail   | RFPs / Portfolio                                                             ⌘K      |
| 224    +--------------------------------------------------------------------------------------+
|        | RFPs                                                      [Add RFP  N]               |
| Today 8| 3 RFPs · 1 drafting · 2 in package acquisition                                       |
| RFPs  3|--------------------------------------------------------------------------------------|
| Intake4| Library health: 0 of 3,520 approved · 0 with an owner · stale not computed · 122 to review  Open |
|        |--------------------------------------------------------------------------------------|
|        | [All 3][Due in 72 h 0][Pre-decision 0][White glove 1][Awaiting decision 0][Awaiting SME 1] |
|        | [/ Filter by name, issuer, solicitation no.]            [Columns] [Export CSV]         |
|        |--------------------------------------------------------------------------------------|
|        | Pri | Name / issuer                 | Owner      | State    | Schedule | Tier  | Deadline      | Next action        | Gates | SME |   |
|        | 1   | SGI RFP 26-26 Collections Svc | Unassigned | Drafting | On track | White | Oct 22 20:00  | Draft the responses| 33    | 1   | … |
|        |     | Saskatchewan Government Ins.  | Lead: none |          |          | glove | UTC · 30 days |                    |       |     |   |
|        | 2   | Unity Health Primary & Sec…   | Unassigned | Package  | Watch    | None  | Not extracted | None set           | 0     | 0   | … |
|        | 3   | Denver Health RFP No. 1190    | Unassigned | Package  | Watch    | None  | Not extracted | None set           | 0     | 0   | … |
+--------+--------------------------------------------------------------------------------------+
```
- Title row: `PageHeader`, facts line counts RFPs by `lifecycle_state`.
- Health strip: compact `HealthStrip` (leadership reads library health here, IA "Who lands where"); links to `/content`.
- View bar: `SubNav` segments with counts; URL `?view=`.
- Table: `DataTable`, one line per row, row click opens `/rfps/[id]` (redirects to the current stage).
- Handoff card opens in a `Sheet` on the right; the evidence panel isn't used on this page.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Title, facts line | `PageHeader` | `app/rfps/page.tsx` | `rfp_opportunities.lifecycle_state` counts | No lede paragraph |
| Header | Add RFP | `Button` primary + `Dialog` | `app/work/add-rfp-dialog.tsx` | `createRfp` (`app/work/actions.ts`): rfp_name, issuer_name, line_of_business, submission_deadline, submission_timezone | Moves here from `/work`. Deadline uses `Calendar` + time; timezone is a `Select`, not free text |
| Strip | Library health | `HealthStrip` (compact) | new | `content_items.trust_status`, `owner_id`, `last_reviewed_at` | Same numbers as `/content`; one line, no meters |
| Views | All, Due within 72 hours, Pre-decision work, White glove, Awaiting decision, Awaiting SME | `SubNav` | `app/work/page.tsx` `VIEWS` | `prioritize()`, `hoursUntil()`, `rfpSignalCounts().awaiting_sme_count` | Keep every existing view and its empty copy |
| Toolbar | Filter | `InputGroup` + `Kbd` | new | client filter on name, issuer, `solicitation_number` | nuqs `?q=` |
| Toolbar | Columns | `DropdownMenu` | new | TanStack column visibility | Saved to URL |
| Toolbar | Export CSV | `Button` secondary | new | visible rows | Client-side CSV; nothing sends |
| Table | Priority | text + `Tooltip` | `CommandCenterTable` | `priorityLevel()`, `PRIORITY_LEVELS`, `PRIORITY_FORMULA` | Number plus level word; formula in header tooltip |
| Table | Name, issuer | link, secondary line | `CommandCenterTable` | `rfp_name`, `issuer_name`, `solicitation_number` (mono) | Truncate with title tooltip |
| Table | Owner, lead | `Avatar` + name | `CommandCenterTable` | `opportunity_owner_id`, `rfp_lead_id` → `people.name` | "Unassigned" in `text-secondary`, never amber (AUDIT finding 1) |
| Table | State | `StatePill` | `StateChip` | `lifecycle_state` | `mine` variant when the next act is the viewer's |
| Table | Schedule | text + Lucide icon | `RiskChip` | `riskLevel()`, `RISK_EXPLAIN` | "On track", "Watch", "At risk" in neutral text with `clock` / `clock-alert`; schedule never uses governance hues. "At risk" once the deadline has passed, or inside 72 hours before drafting. "Watch" when the next act is overdue (as the Next action cell says it), a milestone is at risk or missed, a gate is open before the RFP is pursued, or a blocker is recorded, deadline or not. "On track" only with a deadline set and none of those. Nothing at all with no deadline and nothing late, or once the bid is sent or closed (UI polish M1). Desktop table only: the phone row carries the deadline's countdown beside the issuer, and the next act. |
| Table | Tier | Tag | `CommandCenterTable` | `support_tier` | "None" when null |
| Table | Deadline | date + countdown | `formatDeadline()` | `submission_deadline`, `submission_timezone` | Tabular; "(timezone not confirmed)" when the tz field is missing, as on SGI |
| Table | Next action | text + due line | `CommandCenterTable` | `next_action`, `next_action_due_at` | |
| Table | Blocker | text + `octagon` icon | `CommandCenterTable` | `blocker` | Neutral text. The blocked slab is reserved for refused always-human preconditions |
| Table | Package | text | | `package_completeness_state` | Hidden by default |
| Table | Gates, Milestones, SME | right-aligned counts | `Count` | `rfpSignalCounts()` | Zero renders `text-tertiary` |
| Table | Spend | right-aligned money | new | `sum(ai_runs.cost_usd)` by `rfp_id` | Two decimals ("$0.71"), hidden by default |
| Row menu | Open handoff card | `DropdownMenu` item → `Sheet` | `components/work/handoff-drawer.tsx` | `handoffCard()` | Four questions, "Copy as text" button stays |
| Row menu | Assign owner | `DropdownMenu` item → `Dialog` | `components/work/owner-form.tsx` | `assignOwner` | Owner and lead use `Combobox` over 54 `people` |
| Row menu | Copy link | item | new | `/rfps/[id]` | |

## States
| State | What renders |
|---|---|
| Empty | `EmptyState`: "No RFPs yet." Next act: "Open the intake queue" (`/intake`). Secondary link "Load demo data" to `/settings#demo-data` |
| View empty | "Nothing is due inside 72 hours." (per view copy from `VIEWS`) with "Show all" |
| Loading | 8 `Skeleton` rows at row height; header and views render at once |
| AI job running | Not applicable; no job starts here. A running job on an RFP shows a blue `loader-circle` beside its state pill |
| Error | Inline banner above the table: "Couldn't load RFPs. Reload the page." with the error text in a `Collapsible` |
| Partial data | Missing deadline: "Not extracted". Missing owner: "Unassigned". Signal counts that fail to load show "?" with a tooltip |
| Permission-limited | Leadership: no Add RFP, no row menu acts except Copy link and Open handoff card. Owner cell reads "Nikki Parker assigns" instead of an Assign button |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row selection |
| Enter | Open the selected RFP |
| H | Open the handoff card for the selected row |
| O | Assign owner for the selected row |
| N | Add RFP |
| 1 to 6 | Switch view |
| / | Focus filter |
| ⌘\ | Toggle evidence panel (no-op here) |
| ? | Shortcuts |

## Always-human rule
None. Owner assignment is recorded with the actor (`assignOwner` writes `workflow_events`) but isn't on rule 12. Every rule 12 act happens on a stage page; this page links to it.

## Copy
- Title: "RFPs". Button: "Add RFP". Dialog title: "Add an RFP". Dialog help: "Enough to open a record. Extraction fills the rest once the package is loaded." Submit: "Add RFP".
- Owner dialog: "Owner and lead". Submit: "Save owner and lead". Actor line: "Records as Nikki Parker".
- Handoff sheet: "Where is it", "Who owns it", "What's next", "What's blocked". Button: "Copy as text". Toast: "Handoff card copied."
- Empty: "No RFPs yet. Convert an item from intake, or add one by hand."

## Open questions
- Does Today also keep an "Add RFP" entry, or only ⌘K and this page?
