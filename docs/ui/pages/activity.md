# Activity

`/rfps/[id]/activity` · Wave 2 · Replaces `/rfps/[id]/timeline`

**Wave 1.** Route stays at `/timeline` and lights Activity in the shared `StageBar` (Activity has no sub-nav). Only `RfpHeader` + `StageBar` change.
**Wave 2.** Folder moves to `/rfps/[id]/activity` with a `redirect()` stub at `/timeline` that keeps `?actor_type=`, `?family=`, `?correlation_id=`, `?ai=`.

## Job
Show the append-only audit trail for one RFP, filterable by actor, event family and run, with every row one click from its evidence.

## Users and the act it leads to
Nikki answering "who did what, when and why", leadership in a debrief, Connor checking model spend. No act on the record; the page leads to evidence (a row opens the object) and to an export.

## Layout
```
+--------+--------------------------------------------------------------+-----------------------+
| rail   | RFPs / SGI RFP 26-26 / Activity                        ⌘K   |                       |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Pursue · White glove · $0.71   |
|        | Package Decide Write Submit [Activity]                      | evidence 400          |
|        |--------------------------------------------------------------| event #41             |
|        | 55 events · 21 AI runs · $0.71 spent                         | Bid decision recorded |
|        | Actor v  Event v  [AI run detail]  / Find    [Export CSV]    | nikki.parker, user    |
|        |--------------------------------------------------------------| Needs diligence →     |
|        | Time        | Actor          | Event                | State  | pursue (override)     |
|        | Sep 22 04:52| Nikki Parker   | Bid decision recorded| → Pursue| "Canadian public-    |
|        | Sep 22 04:52| decide.package | Decision package ... |         | sector collections   |
|        | Sep 22 04:52| Nikki Parker   | Support tier assigned|         | inside our..."       |
|        | Sep 22 04:51| extract.run    | Requirements extr... |         | [Open in Decide]     |
+--------+--------------------------------------------------------------+-----------------------+
```
- Facts line: event count, AI run count, spend for this RFP (the RFP header shows the same spend once, two decimals).
- Toolbar: `FacetFilter` for actor type and event family (replaces 19 chips, AUDIT), `Switch` for AI run columns, find, export.
- Table: `DataTable`, sequence order, newest first by default (sortable). Row click opens `?ev=event:<sequence>`; runs open `?ev=run:<ai_run_id>`.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Facts line | `PageHeader` | timeline page | `workflow_events` count by `rfp_id`; `ai_runs` count and `sum(cost_usd)` | |
| Toolbar | Actor filter | `FacetFilter` | actor chips | `ACTOR_TYPE`, `?actor_type=` | Labels "Person", "System", "AI" |
| Toolbar | Event filter | `FacetFilter` | family chips | first segment of `event_type`, `?family=` | Word labels: "Bid decision", "Package item", "SME question" (not `package_item`) |
| Toolbar | One run | removable `Badge` | correlation chip | `?correlation_id=` | "One run: attest-5b69… Clear" |
| Toolbar | AI run detail | `Switch` | "Show AI run detail" link | `?ai=1` | Adds provider/model, tokens, cost columns |
| Toolbar | Export CSV | `Button` secondary | `timeline/export-button.tsx` `TimelineExport` | filtered rows incl. provider, model_id, tokens, cost_usd | Client-side download, as today |
| Table | Time | tabular date | timeline page | `event_at` | Absolute time with timezone in tooltip |
| Table | Actor | `Avatar` for people, mono for systems | timeline page | `actor_id`, `actor_type` | "Nikki Parker" for `nikki.parker`; systems stay `module.function` in mono |
| Table | Event | text | timeline page | `event_type` | Sentence-case words from a label map, mono type in tooltip |
| Table | State change | text with arrow | timeline page | `previous_state`, `new_state` | `label()` words |
| Table | Reason | truncated text | timeline page | `reason` | Full text in the panel |
| Table | Related object | link | `TAB_FOR_OBJECT` | `related_object_type`, `related_object_id` | Links to the stage routes (Triage, Plan & assign, Draft, Review, Submit, Debrief), not old tab names |
| Table | Run | mono link | timeline page | `correlation_id` | Click filters to the run; `R` key does the same |
| Table | Provider and model, tokens, cost | text, right-aligned numbers | timeline page | `ai_runs.provider`, `model_id`, `input_tokens + output_tokens`, `cost_usd` | Cost two decimals in the cell, four in the panel; "Unpriced" when null |
| Panel | Event detail | `EvidencePanel` kind `event` / `run` | new | full event incl. `metadata`; run provenance envelope | "Open in <stage>" link |

## States
| State | What renders |
|---|---|
| Empty | "No events yet. Load a package or record a decision and the trail starts here." with "Go to Package" |
| Filter empty | "No event matches these filters." with "Clear filters" |
| Loading | Table skeleton |
| AI job running | New events append at the top as they land; a blue dot marks rows added since the page opened |
| Error | "Couldn't load the trail." with the error in a `Collapsible` |
| Partial data | Event with no related object: cell blank. Run with no price: "Unpriced" |
| Permission-limited | Same view for everyone; the trail is read-only by rule 7 |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row |
| Enter | Open event in the evidence panel |
| R | Filter to the selected row's run |
| Esc | Clear the run filter |
| A | Toggle AI run detail |
| / | Find |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
None. The page shows the record of every rule 12 act (actor, rationale, override reason) and never edits it (rule 7: events are append-only).

## Copy
- Stage label "Activity". Facts: "55 events · 21 AI runs · $0.71 spent".
- Switch: "AI run detail". Button: "Export CSV".
- Empty and filter-empty strings above.

## Open questions
- None.
