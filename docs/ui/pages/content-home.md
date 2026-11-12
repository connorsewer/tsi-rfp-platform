# Library home

`/content` · Wave 1 · Replaces the 50-row read-only table. Library design (Cowork `work/content-library-design-2026-09-22.md`) §7 "Library home".

Prototype: [`../prototypes/library.html`](../prototypes/library.html) · screenshot [`library.png`](../prototypes/library.png)

**D-258 (19 Oct 2026):** the list below now opens as a reading list (the question, the answer's first two lines, one meta line and Used; flat in Most used, Recently used and search, grouped by trust in the other sorts; DESIGN.md Reading list). The table drawn here is Show as › Table. Part 2: the facet column drawn here is gone; its facets are the toolbar's Filter menu (counts in each submenu, chips under the toolbar for what's on) and the cleanup lists are the View menu (charters.md Entries). Part 3: the preview drawn here leads with the answer, and a cleanup list's rows carry a reason line. **D-264 (21 Oct 2026):** the View menu also holds saved views: Save this view… keeps the filters on now under a name and can assign it to a person, who finds it under Assigned to me.

## Job
Find any of the 3,520 items in seconds, see its trust and state at a glance, and see how healthy the library is.

## Users and the act it leads to
Nikki and writers (daily, looking up answers), custodians (Nikki, Connor, Joanna, Neil) during curation, leadership (health strip, now and then). Acts reached from here: open an item, send items for review, export CSV. Promotion to trusted happens on the item (content-detail.md), never from the list.

## Layout

```
┌ rail ┬ top bar: Library ─────────────────────────────────────────── ⌘K ┐
│      ├ main ────────────────────────────────────────────┬ preview 400 ──┤
│      │ Library                               [Export CSV]│ Preview  ⌘\ ✕ │
│      │ 3,520 items · imported from Responsive and the KB │ ◌ Unreviewed  │
│      │ [⌕ Search 3,520 answers, or ask …       /] [Search|Ask]│ Title       │
│      │ ┌Approved┬With an owner┬Ever reviewed┬Stale────┐ │ Type · LOB ·  │
│      │ │0 of 3,520│0 of 3,520│12 items    │Not      │ │ Topic · Owner │
│      │ └──────────┴──────────┴────────────┴computed─┘ │ Used · Reviewed│
│      │ [◌ Needs review 122] [Expiring 0] [Conflicting –] │ excerpt        │
│      ├ facets 184 ┬ table ───────────────────────────────┤               │
│      │ Trust      │ 3,520 items        Sort [Most used▾] │               │
│      │ ☐ Unrev.   │ Title        Trust    Topic  LOB Used│               │
│      │ LOB        │ …36 px rows, virtualized              │[Open item ↵] │
│      │ Topic …    │                                       │[Send for review]│
└──────┴────────────┴───────────────────────────────────────┴───────────────┘
```

## Elements

| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Title, count line | `PageHeader` | custom | `count(content_items)`, latest `content.import_completed` event | |
| Header | More › Download CSV, Download Markdown | menu items | | `src/app/content/export/[tab]/route.ts` through `lib/export/table.ts` (D-510) | The current filtered set; Nikki asked for CSV and Excel. Every Library tab has the same two items |
| Search | Search box | `input-group` + `kbd` | shadcn | `searchContent()` (`src/lib/retrieve/search.ts`, FTS5 bm25) | Debounced 150 ms, `?q=` via nuqs. Results replace the table rows and add a "why it matched" snippet column |
| Search | Search / Ask switch | `toggle-group` | shadcn | `?mode=` | Ask routes to `/content/search?ask=` (Wave 2); in Wave 1 the Ask segment is absent, not disabled |
| Health | HealthStrip | `HealthStrip` | custom | approved = trust in (approved_trusted, approved_with_conditions); with owner = `owner_id` not null; ever reviewed = `last_reviewed_at` not null, median days since; stale = `trust_status = 'stale'` | Each figure has a neutral meter and one line saying what moves it ("Owners by rule not run yet"). A figure that can't be computed says so; it never shows a fake zero |
| Queues | Queue tiles | `toggle-group` of links | custom | review_needed count; expiring = `next_review_due_at` within 30 days; conflicting = items with an open conflict proposal (Wave 2) | Selecting a tile filters the table (`?queue=`). Tiles with no data explain why ("no review dates set") |
| Facets | FacetFilter groups | `FacetFilter` | custom | counts from `content_items`: trust_status, line_of_business_tags, domain_tags, content_type, owner, origin | Checkbox lists with counts; top 8 then "Show all 14". Facet state in the URL. Library design §4 facets (offering, entity, market) join when the migration lands |
| Table | DataTable | `DataTable` (TanStack Table + Virtual) | adopted | `content_items` | Columns: Title (flex, truncates, tooltip), Trust (`GovernanceChip`), Topic (first + "+N"), LOB ("All LOBs" when more than three), Used (right, tnum). Hidden by default, in the column menu: Owner, Last used, Last reviewed, Origin, Type, Length |
| Table | Sort | `dropdown-menu` | shadcn | `?sort=` | Most used (default), Recently used, Title, Least recently reviewed |
| Table | Row selection | checkbox column (appears on hover or with X) | custom | | D-048. The toolbar row becomes the bulk bar: "N picked", Clear, Change (Owner, Topics, Line of business, Next review date, Find and replace in these, Download for Word), Send for review (one packet link), Record decision. Bulk approval is capped by `policy.library.bulk_approve_max` and leaves flagged entries out |
| Table | Find and replace | `Sheet` | custom | the picked entries, else the rows shown | Preview with each change in context, untick any, then apply; each change is a new version |
| Preview | Preview panel | `EvidencePanel` kind `item` | custom | selected row | Trust chip, title, facts list, first 420 characters of the body, actions: Open item (primary), Send for review |

## States

| State | What renders |
|---|---|
| Empty library | "The library is empty. Import the Responsive export from Settings." with a link |
| No results | "No items match 'search words'." plus "Clear filters" and "Ask instead" (Wave 2) |
| Loading | Health strip figures as skeleton blocks; 12 skeleton rows |
| AI job running | Wave 2 machine curation (facets, dedup, owners by rule) shows a `JobStatus` line under the health strip: "Classifying topics 1,240 of 3,520" |
| Error | Table area error with Retry; search box keeps its text |
| Partial data | Health figures that need missing fields say "Not computed" with the reason; queue tiles likewise |
| Permission-limited | Leadership: no row selection, no Send for review. Export CSV is open to anyone who can see the library (Connor, 2026-09-22: no extra export controls) |

## Keyboard

| Key | Does |
|---|---|
| / | Focus search |
| J / K | Move the row selection; the preview follows |
| ↵ | Open the selected item |
| X | Toggle the row checkbox |
| Shift X | Pick every row shown, or unpick them |
| Esc | Clear the picks |
| ⌘\ | Toggle the preview panel |
| F | Open the Filter menu |
| C | Copy the previewed entry's answer |

## Always-human rule
Content promotion to trusted (rule 12) is always a named person's act. D-048 lets that person record one decision over picked entries, with the same form as the detail page (no default choice, the note rules, the actor line), writing one ledger row per entry; entries a check flagged are left for their own page, and `policy.library.bulk_approve_max` set to 0 turns bulk approval off. Imported items read "Unreviewed" until a named reviewer acts.

## Copy
Title "Library". Search placeholder "Search 3,520 answers, or ask a question in plain words" (count live). Health labels: "Approved", "With an owner", "Ever reviewed", "Stale". Queue tiles: "Needs review", "Not reviewed yet", "Expiring in 30 days" (D-049: "Not reviewed yet" sorts by "Review order"; conflicts are the Cleanup facet's "Conflicting facts" rather than a tile). Cleanup facet (D-049): "Duplicate copy", "Conflicting facts", "No real answer", "Likely out of date", "One client only", "Not in final Responsive export" (it reads the last export before the team left Responsive in July 2026; D-256). Archived, superseded and rejected entries and duplicate copies are hidden by default behind a quiet "N retired or folded hidden" line beside the count; its button reads "Hide retired copies" once they show.

## Open questions
- The Friday curation pass (library design §9) will change the health numbers; the strip should read live, not from a snapshot.
