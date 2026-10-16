# Page specs

**Current:** [`charters.md`](charters.md) (what each page is for, its primary act, regions and budget) and [`app-map.md`](app-map.md) (which page owns each fact and act). UI PRs are checked against them (docs/WORKFLOW.md, Page fit). The per-page specs below are the September Wave 1 and 2 build specs, kept for history; where they disagree with a charter, the charter wins.

One file per page. Rules and tokens live in [`../../DESIGN.md`](../../DESIGN.md); routes in [`../IA.md`](../IA.md); components in [`../components.md`](../components.md). A spec names components by their `components.md` names and never restates tokens.

| Spec | Route | Wave |
|---|---|---|
| [shell.md](shell.md) | every page | 1 |
| [today.md](today.md) | `/today` | 1 |
| [write-answers.md](write-answers.md) | `/rfps/[id]/drafting` in Wave 1, `/rfps/[id]/write` in Wave 2 | 1 |
| [content-home.md](content-home.md) | `/content` | 1 |
| [content-detail.md](content-detail.md) | `/content/[id]` | 1 |
| [rfps-portfolio.md](rfps-portfolio.md) | `/rfps` | 2 |
| [intake.md](intake.md) | `/intake`, `/intake/[id]` | 2 |
| [package.md](package.md) | Package stage: files, fields, requirements, gates | 2 |
| [decide.md](decide.md) | Decide stage: decision, plan | 2 |
| [write-sme.md](write-sme.md) | Write › SME questions | 2 |
| [write-library-used.md](write-library-used.md) | Write › Library used | 2 |
| [write-registry.md](write-registry.md) | Write › Facts registry | 2 |
| [submit.md](submit.md) | Submit stage: export, checklist, authorization, receipt, outcome | 2 |
| [overview.md](overview.md) | `/rfps/[id]/overview` | D-193 |
| [activity.md](activity.md) | Activity | 2 |
| [content-search.md](content-search.md) | `/content/search` | 2 |
| [content-review.md](content-review.md) | `/content/review` | 2 |
| [content-inbox.md](content-inbox.md) | `/content/inbox` | 2 |
| [sme-packet.md](sme-packet.md) | `/r/[review_id]` | 2 |
| [settings.md](settings.md) | `/settings` | 2 |
| [policy.md](policy.md) | `/policy` | 2 |

## Template

```markdown
# <Page name>

Route · Wave · Replaces

## Job
One sentence.

## Users and the act it leads to
Who, how often, and the decision or action the page exists to produce.

## Layout
ASCII wireframe at 1440 wide (rail, header, regions, evidence panel), then one line per region.

## Elements
| Region | Element | Component (components.md) | Source | Data (table.column or function) | Notes |
Every element, including every button and every server action it calls (name the existing action in src/ when there is one).

## States
| State | What renders |
Always cover: empty, loading, AI job running, error, partial data, permission-limited (read-only viewer). Add page-specific states.

## Keyboard
| Key | Does |

## Always-human rule
Which item(s) on AGENTS.md rule 12 this page enforces, and exactly how the UI makes the act explicit (form, rationale, actor line, button label, what's never preselected). "None" is a valid answer when true; say what the page defers to.

## Copy
The page's fixed strings: title, empty states, button labels, confirmation text. VoiceDNA: no em dashes, TSI is always "TSI".

## Open questions
Only real ones.
```
