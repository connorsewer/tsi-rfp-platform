# Search and ask

`/content/search` · Wave 2 · New

## Job
Find the library item that answers a question, or ask the library for a composed answer with one citation per claim, and see at once whether each source is usable.

## Users and the act it leads to
Writers and Nikki several times a day, SMEs occasionally. Acts: open an item, insert an item into the current answer (when arriving from Write), route an SME question when evidence is missing, request review of a weak source.

## Layout
Three panes (library design doc section 7): facets, results or composed answer, selected item detail. The shell's evidence panel is the right pane here.
```
+--------+-------------------+----------------------------------------------+---------------------+
| rail   | Library / Search                                                     ⌘K   |           |
| LIBRARY|---------------------------------------------------------------------------------------|
| >Libr. | [/ MFA                                                   ] [Search | Ask]  Enter       |
|  Review|-------------------+----------------------------------------------+---------------------|
|  Inbox | LOB               | 52 results for "MFA" · 0 approved            | ARM - Describe your |
|        | [ ] ARM 9         | [Results] [Answer]                            | identity and access |
|        | [ ] Corporate 3   |----------------------------------------------| ◌ Unreviewed        |
|        | Offering          | ARM - Describe your identity and access ... | Owner: none         |
|        | Entity            | ◌ Unreviewed · ARM · Info security · no owner| (suggested: Security|
|        | [ ] TSI Canada 2  | "...MFA enforcement, privileged account..." | Andrew Budish)      |
|        | Market            | Matched: FTS on "MFA", judge 0.81            | Applicability       |
|        | Topic             |----------------------------------------------| Versions · Usage    |
|        | [x] Info security | TSI Canada - How does your software handle...| Used in 1 RFP       |
|        | Trust             | ◌ Unreviewed · TSI Canada · Info security    | [Open item]         |
|        | Risk · Owner      |                                              | [Request review]    |
|        | Freshness         | list 280        results flex                 | panel 400           |
+--------+-------------------+----------------------------------------------+---------------------+
```
- Search box spans the page; `Search` / `Ask` is a `ToggleGroup` bound to `?mode=`.
- Left: `FacetFilter` stack (LOB, offering, entity, market, topic, trust, risk, owner, freshness), counts per value.
- Center: `LibraryCard` list, virtualized; or the composed answer.
- Right: `EvidencePanel` with `?ev=item:<content_item_id>`, tabs Evidence, Applicability, Versions, Usage.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Top | Search box | `InputGroup` + `Kbd` | new | `?q=` | `/` focuses it from anywhere on the page |
| Top | Search / Ask | `ToggleGroup` | new | `?mode=search|ask` | Ask runs one model job |
| Left | Facets | `FacetFilter` x9 | new | `content_items.line_of_business_tags`, `domain_tags`, `trust_status`, `owner_id`, `last_reviewed_at`; offering, entity, market, risk_level from `metadata` until the section 3 columns land (proposed, not in schema) | Counts reflect the current query |
| Center | Results facts | text + `VerdictRollup` | new | hit count by `trust_status` | |
| Center | Result card | `LibraryCard` | new | `searchContent(db, opts)` → `SearchHit`; title, first 200 chars (`contentBody()`), trust, facets, owner, last reviewed, source count, risk, why it matched (FTS snippet or rerank reason from `rerankWithJudge()`) | Selected card `surface-selected`; hover preview via `HoverCard` |
| Center | Virtual list | `@tanstack/react-virtual` | new | | Past 200 hits |
| Center | Composed answer | reading text with `CitationRef` per claim, `ClaimRow` list | new | Ask job output: claims, citations (content_item_id + content_hash), applicable conditions, missing or conflicting evidence, required reviewers | Provenance via `ai_runs`; dashed "suggested" frame; never saved to the library from here |
| Center | Abstention | inline message + button | new | named reason: no approved evidence, only stale evidence, conflicting evidence | "Ask an SME" opens the draft-question `Sheet` (`draftQuestion`, needs an RFP context) or copies a question when there is none |
| Center | Insert into answer | `Button` secondary on card | new | `?from=write&rfp=&q=` context | Only when arriving from Write; returns to Answers with the item attached |
| Right | Item detail | `EvidencePanel` kind `item` | new | `content_items`, `source_references`, `verification_ledger`, `content_versions` (proposed), usage from `response_items.source_content_item_ids` | "Open item" to `/content/[id]` |
| Right | Request review | `Button` secondary → `Sheet` | new | creates a review request (`content_change_proposals`, proposed) | Same sheet as Write › Library used |

## States
| State | What renders |
|---|---|
| Empty (no query) | Recent searches and three starters from the queues: "Needs review by me", "Expiring in 30 days", "Conflicting" |
| No results | "Nothing matches 'X' with these filters." with "Clear filters" and "Ask instead" |
| Loading | Results skeleton (6 cards); facets keep their last counts |
| AI job running | Ask: `JobStatus` "Composing an answer from 8 sources" in the center; results stay one click away |
| Error | Search error: message under the box. Ask refused: the provider message and "Show results instead" |
| Partial data | Item with no owner: "No owner" plus the suggested owner dashed. Only unreviewed hits (today's library): facts line says "0 approved" and every card shows its chip |
| Stale only | Ask abstains with "Only stale evidence" and offers owner review |
| Permission-limited | Viewers search and read; Request review and Insert hide behind "Custodians request review" text |

## Keyboard
| Key | Does |
|---|---|
| / | Focus search |
| ⌥A | Toggle Search / Ask (Tab stays normal focus order) |
| J / K | Move between result cards |
| Enter | Open the selected card in the right pane |
| O | Open the item page |
| I | Insert into answer (from Write) |
| F | Focus facets |
| ⌘↵ | Run Ask |
| ⌘\ | Toggle the right pane |
| ? | Shortcuts |

## Always-human rule
None directly. Content promotion to trusted is deferred to the Review center. The page makes trust visible on every card, never presents an unreviewed item as approved, and labels every composed answer "suggested" with its sources.

## Copy
- Placeholder: "Search the library or ask a question". Toggle: "Search", "Ask".
- Answer header: "Suggested answer from 8 sources. Review before use."
- Abstentions: "No approved evidence for this.", "Only stale evidence.", "The sources disagree." Button: "Ask an SME".
- Card match line: "Matched: <snippet>".

## Open questions
- Ask with no RFP context: where does "Ask an SME" route, since `sme_questions.rfp_id` is required?
- Facets offering, entity, market and risk need the section 3 columns. Show them disabled-free (hidden) until the columns exist, or derive from title prefixes ("TSI Canada - ", "ARM - ") for the demo?
