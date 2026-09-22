# Source inbox

`/content/inbox` · Wave 2 · New (rail: Library › Inbox, count 0)

## Job
Show every proposed change to the library, grouped by what triggered it, and let a custodian approve, approve with conditions, return or reject each one. Nothing enters the library by import alone.

## Users and the act it leads to
Custodians (Nikki, Connor, Joanna, Neil), weekly after the SharePoint finals ingest, and whenever an edit in Write proposes a change. Acts per proposal (design doc section 6): approve, approve with conditions, return, reject. Approving a `revise` writes a `content_versions` row and calls `promoteContentItem`.

## Layout
```
+--------+------------------------------+---------------------------------------------------------+
| rail   | Library / Inbox                                                              ⌘K       |
| LIBRARY|------------------------------+---------------------------------------------------------|
|  Libr. | Inbox              0 open    | Revise: "Describe your authentication and ..."          |
|  Review| Trigger v  Verdict v  Owner v| Trigger: weekly finals · SGI 26-26 final response       |
| >Inbox |------------------------------| Jev: same question, materially different  0.87 (suggested)|
|        | Weekly finals (0)            | Affected item: v1 · ◌ Unreviewed · Owner: none          |
|        |   Revise   (0)               |---------------------------------------------------------|
|        |   Create   (0)               | DiffView: current v1  |  proposed                        |
|        |   Conflict (0)               |---------------------------------------------------------|
|        | Edits in Write (0)           | Sources [1] final response p. 12  [2] registry fact      |
|        | Library edits (0)            |---------------------------------------------------------|
|        | Registry changes (0)         | Your decision                           (HumanActForm)  |
|        |                              | ( ) Approve ( ) Approve with conditions                 |
|        |                              | ( ) Return ( ) Reject      Rationale [              ]   |
|        | groups 360                   | Records as Nikki Parker        [Record decision ⌘↵]    |
+--------+------------------------------+---------------------------------------------------------+
```
- Left: proposals grouped by `trigger_type`, then by Jev verdict, as a `Collapsible` tree of `Item` rows. Counts on every group.
- Right: the selected proposal: trigger, Jev verdict and confidence, affected item, diff, sources, decision form.
- The wireframe shows a sample proposal shape; the demo inbox is empty (0), see States.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Left | Filters | `FacetFilter` | new | `trigger_type`, Jev verdict, affected item owner | URL-synced |
| Left | Groups | `Collapsible` + `Item` | new | `content_change_proposals` (proposed, not in schema): change_type, trigger_type, status = open | Triggers: weekly finals, edit in Write ("propose to library"), library edit on an approved item, registry change (stale) |
| Left | Row | `Item` | new | proposal title, affected `content_items.title`, age | `StatePill` for proposal status |
| Detail | Trigger line | text + link | new | `trigger_type`, source artifact (final response file, RFP + requirement, editor) | Link opens `?ev=chunk:` on the source |
| Detail | Jev verdict | `GovernanceChip` dashed "suggested" + `ConfidenceMeter` | new | judge output: same, materially different, no match, contradicts; probability | Contradicts family for "contradicts the registry or an approved item"; neutral Tag for the other three (they're routing, not verdicts) |
| Detail | Affected item | `LibraryCard` compact | new | `content_items` row for `revise`; none for `create` | "New item, typed past_response_example, trust opportunity_specific" for create |
| Detail | Diff | `DiffView` | new | current body (`content_versions`, proposed) vs `proposed_content` | Create shows the proposed text alone |
| Detail | Sources | `CitationRef` list | new | `content_change_proposals.source_reference_ids` → `source_references` | |
| Detail | Owner and reviewer | `Avatar` + text | new | item `owner_id`; `governance_rules` required reviewer (proposed) | Conflicts also route to the registry verifier |
| Detail | Record decision | `HumanActForm` inline | new | approve: write `content_versions` + `promoteContentItem({to: approved_trusted})`; with conditions: `to: approved_with_conditions` + `usage_conditions`; return: status `returned` + rationale; reject: status `rejected` | Create approvals land as `opportunity_specific` unless the custodian picks a reusable status explicitly |
| Detail | Record usage only | text | new | Jev "same claim, same text" | No proposal is created; the inbox never shows these, but the group header counts them ("<n> matched, usage recorded") |

## States
| State | What renders |
|---|---|
| Empty (demo today) | "No proposals. The weekly finals feed and 'propose to library' in Write land here." One next act: "Open Review" (the 122 waiting items) |
| Group empty | Group shows "(0)" and stays collapsed |
| Loading | Tree skeleton; detail skeleton |
| AI job running | Weekly ingest: `JobTray` "Comparing <n> answers from <file>" with progress; proposals appear as they're written |
| Error | Ingest failure: banner with the file name and error; nothing half-written is shown |
| Partial data | Proposal whose affected item was archived since: "The item was archived on <date>. Approving restores it as a new version." |
| Conflict | Contradicts chip, both texts, and the registry fact in the panel (`?ev=fact:`); approve requires an override reason |
| Permission-limited | Non-custodians see proposals read-only: "Nikki Parker, Connor Laughlin, Joanna and Neil decide inbox items" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous proposal |
| [ / ] | Previous or next group |
| 1 / 2 / 3 / 4 | Pick approve, with conditions, return, reject |
| ⌘↵ | Record decision |
| / | Filter |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

Note: `[` also collapses the rail (DESIGN Layout). On this page `[` and `]` move groups only when focus is in the tree; elsewhere `[` keeps its rail meaning.

## Always-human rule
Content promotion to trusted (rule 12). The form: evidence summary (trigger, Jev verdict labelled "suggested", diff, sources) on top; no option preselected, even when Jev's confidence is high; rationale required for every option; override reason required when approving against a contradicts verdict; "Records as Nikki Parker"; button label follows the pick ("Approve change", "Approve with conditions", "Return change", "Reject change"). Nothing from the finals feed is ever approved by import.

## Copy
- Title "Inbox". Group labels "Weekly finals", "Edits in Write", "Library edits", "Registry changes".
- Verdict words: "Same question, different answer", "No match in the library", "Contradicts the registry", "Contradicts an approved item".
- Empty: see States.

## Open questions
- `content_change_proposals`, `content_versions` and `governance_rules` are proposed tables (design doc section 3). Until they exist this page has no data; ship it behind the empty state for Friday, or defer the route?
- Does "Edits in Write" create a proposal on every material edit, or only when the writer presses "Propose to library"?
