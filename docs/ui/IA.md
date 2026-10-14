# Information architecture

Decided 2026-09-22 (DECISIONS.md D-017). Diagram: [ia.svg](ia.svg) ([ia.png](ia.png)).

![IA](ia.png)

## The four calls

1. **The front door is Today, a queue of decisions.** Nikki's day is a list of named acts: confirm a deadline, decide a gate, record pursue, approve answers, attest a package. Each queue item carries its evidence summary and opens its form beside the list. The RFP table moves to `/rfps` as the portfolio view that leadership reads.
2. **The library and the RFP feed each other in three places.** In Write, every question shows its supporting library items as cards in the evidence panel, and an answer can be proposed back to the library. Write › Library used lists every item this RFP cites, with trust status and a bulk "send for review". On the library side, every item shows a Used-in count and a Usage tab listing RFPs and whether the answer was edited there. Library acts (review requests, inbox proposals) land on Today next to RFP acts. A top-level Library tab inside each RFP was rejected: library relevance is per question, and the evidence panel is where the question is.
3. **Eleven tabs become Package, Decide, Write, Submit, plus Activity.** Stages follow the order Nikki works in and never lock. Drafting and Review merge into one Answers workspace, so the draft-check-approve loop happens on one screen.
4. **The evidence panel is global.** It's a right-hand, resizable panel in the shell, not a per-page widget. Any citation, locator, claim, library card or AI-run link opens it. Its state lives in the URL (`?ev=<kind>:<id>[:<locator>]`, via nuqs), so a link to a claim's evidence can be pasted into a message, and Back closes it. Kinds: `chunk` (package text at a page or cell), `item` (library item), `fact` (registry row), `run` (AI run provenance), `event` (workflow event), `page` (one page of an RFP's PDF with its passages marked, from Requirements' "See the whole page", D-196).

## Route map

| Route | Page | Replaces | Wave |
|---|---|---|---|
| `/today` | Today (decisions queue) | `/work` | 1 |
| `/` , `/work` | redirect to `/today` | | 1 |
| `/rfps` | Portfolio table | `/rfps` | 2 (restyle) |
| `/rfps/[id]` | redirect to the current stage | `/rfps/[id]` → package | 1 |
| `/rfps/[id]/package` | Package › Files | `/package` | 2 (Wave 1 regroups only) |
| `/rfps/[id]/package/fields` | Package › Fields | `/extraction` | 2 |
| `/rfps/[id]/package/requirements` | Package › Requirements (and Gates filter) | `/requirements` | 2 |
| `/rfps/[id]/decide` | Decide › Decision | `/decision` | 2 |
| `/rfps/[id]/decide/plan` | Decide › Plan | `/plan` | 2 |
| `/rfps/[id]/write` | Write › Answers (`?q=<requirement_id>&filter=`) | `/drafting`, `/review` | 1 (at `/drafting`), 2 (move) |
| `/rfps/[id]/write/sme` | Write › SME questions | part of `/review` | 2 |
| `/rfps/[id]/write/library` | Write › Library used | new | 2 |
| `/rfps/[id]/write/registry` | Write › Facts registry | `/drafting/registry` | 2 |
| `/rfps/[id]/submit` | Submit › Export | `/export` | 2 |
| `/rfps/[id]/submit/checklist` | Submit › Checklist, authorization, receipt, outcome | `/submission` | 2 |
| `/rfps/[id]/activity` | Activity | `/timeline` | 2 |
| `/intake`, `/intake/[id]` | Intake list and detail | same | 2 (restyle) |
| `/content` | Library home | `/content` | 1 |
| `/content/[id]` | Content detail | new | 1 |
| `/content/search` | Search and ask | new | 2 |
| `/content/review` | Review center | new | 2 |
| `/content/inbox` | Source inbox | new | 2 |
| `/r/[review_id]` | SME packet (no rail, phone-ready) | new | 2 |
| `/settings`, `/policy` | Admin | same | 2 (restyle) |

**Migration rule.** Wave 1 moves no route folders. The RFP layout renders a stage bar that maps the existing tab routes onto stages: `package`, `extraction` and `requirements` light Package; `decision` and `plan` light Decide; `drafting`, `drafting/registry` and `review` light Write; `export` and `submission` light Submit; `timeline` lights Activity. The sub-nav under the stage bar links the same existing routes. Wave 2 moves folders and adds `redirect()` stubs at every old path, so no bookmark breaks. Another session is editing page files this week, and moving folders under it would cause merge pain.

## Rail

```
[TSI logo] RFX
Today              8     ← count of acts assigned to me, bold when > 0
RFPs               3
Intake             4
LIBRARY
  Library
  Review         122
  Inbox            0
ADMIN
  Settings
  Policy
─────────────
Nikki Parker · density · theme
```

The rail is 224 px, light (`--surface-subtle`), and collapses to 52 px icons with `[`. Below 1024 px it becomes a sheet. Model spend moves off the top bar into Settings and the RFP header.

## Who lands where

| User | Arrives at | Sees |
|---|---|---|
| Nikki (daily) | `/today` | Her queue, then the evidence behind each act |
| Writers (daily) | `/today` filtered to "assigned to me", or straight into Write | Answers they own |
| SMEs (54, occasional) | `/r/[review_id]` from an email link | One item: question, proposed answer, evidence, four buttons |
| Leadership (read-only) | `/rfps` | Portfolio table and library health; acts render as "Nikki Parker decides" lines, never as disabled buttons |

## Command palette (⌘K)

Groups: Go to (pages), RFPs (by name, issuer, solicitation number), Requirements in the current RFP (by label, "4.01"), Library items (title search, top 8), Acts (the current page's primary acts, for example "Approve answer", "Run checks"). Recent items first when the query is empty. Built on `cmdk` inside a Base UI dialog.
