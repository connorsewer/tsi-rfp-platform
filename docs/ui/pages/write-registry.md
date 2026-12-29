# Write › Facts registry

`/rfps/[id]/write/registry` · Wave 2 · Replaces `/rfps/[id]/drafting/registry`

**Wave 1.** Route stays at `/drafting/registry` and lights Write in the shared `StageBar`; the Write `SubNav` links it as "Facts registry". Only `RfpHeader` + `StageBar` change. This fixes the AUDIT case where breadcrumb and tab said Drafting while the heading said Facts registry.
**Wave 2.** Folder moves to `/rfps/[id]/write/registry` with a `redirect()` stub at `/drafting/registry`.

## Job
Show the only numbers an answer may reuse, with their source and proof status, so a writer can see why a number check came back amber or red.

## Users and the act it leads to
Writers and Nikki while drafting and checking claims; arrives from a number-check chip ("Not in registry") or the sub-nav. The act it leads to is outside this page: fix the answer, or ask the fact's verifier to sign off. Read-only by design (the registry is rebuilt from the KB, `rules.ts` rule 9 and the canonical-facts contract).

## Layout
```
+--------+--------------------------------------------------------------+-----------------------+
| rail   | RFPs / SGI RFP 26-26 / Write / Facts registry          ⌘K   |                       |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Pursue · White glove           |
|        | Package Decide [Write] Submit Activity                      | evidence 400          |
|        | [Answers] [SME questions 1] [Library used] [Facts registry] | fact: company-        |
|        |--------------------------------------------------------------| headcount            |
|        | 25 facts · 20 verified · 2 need verification · 2 pending     | 10,000+ (demo overlay|
|        | sign-off · 1 external-safe    Proof v  / Find  [Used here]  | pending Budish       |
|        |--------------------------------------------------------------| sign-off). Replaces  |
|        | Fact                  | Value           | Source   | Proof   | registry 4,900.      |
|        | Company headcount     | 10,000+         | Overlay  | Pending approval: Budish       |
|        | Company headcount     | 4,900           | Registry | Verified · superseded for demo |
|        | Certifications        | SOC 2 Type II, … | Overlay  | Pending approval: Budish      |
|        | Partner/attorney net. | 538             | Registry | Needs verification            |
|        | Managed receivables   | $60B+           | Registry | Verified                      |
+--------+--------------------------------------------------------------+-----------------------+
```
- Title row facts: counts by proof status (`facts_registry.governance`).
- Table: `DataTable`, overlay rows first (as `registryOverlayView()` orders them). Row click opens `?ev=fact:<fact_id>`.
- "Used here" toggle filters to facts that this RFP's answers cite.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Facts line | `PageHeader` | `drafting/registry/page.tsx` lede | `registryOverlayView(getDb())` | Counts replace the lede sentence |
| Header | Back to drafting | removed | `drafting/registry/page.tsx` | | The sub-nav replaces it |
| Toolbar | Proof filter | `FacetFilter` | new | `governance` values | |
| Toolbar | Used here | `Switch` | new | facts matched by number checks in this RFP's `response_items.governance_flags` | Shows count, e.g. "Used here 3" |
| Toolbar | Find | `InputGroup` | new | label, value_text | `/` |
| Table | Fact | text + unit line | registry page | `label`, `unit` | |
| Table | Value | text, tabular | registry page | `value_text` | Truncate long values (Certifications) with tooltip |
| Table | Source | text + note | registry page | `source` via `sourceLabel()`, `note` | "Registry", "Demo overlay" |
| Table | Proof | `GovernanceChip` or `PendingApproval` | registry page | `governance`, `pending_sign_off` | verified: supports "Verified"; external-safe: supports "External-safe"; needs-verification: unverified "Needs verification"; pending sign-off: `PendingApproval` "Pending approval: Budish". Replaces raw lowercase enum text (AUDIT) |
| Table | Supersedes | text | registry page | `supersedes`, `superseded_by` | "Replaces registry 4,900" / "Superseded for the demo by 10,000+" |
| Table | Used in | count link | new | answers whose number checks resolve to the fact | Opens Answers filtered `?filter=fact:<fact_id>` |
| Panel | Fact detail | `EvidencePanel` kind `fact` | new | full row, `as_of`, `note`, overlay pair, citing answers | Verifier named from the note |

## States
| State | What renders |
|---|---|
| Empty | "The registry is empty. Rebuild it from the KB." (no in-app act; points to the rebuild script in the repo README) |
| Loading | Table skeleton |
| AI job running | Not applicable |
| Error | "Couldn't read the registry." with the error in a `Collapsible` |
| Partial data | Fact with no unit or note: cells blank, not dashes |
| Used here, none | "No answer on this RFP cites a registry number yet." |
| Permission-limited | Same as everyone: the page is read-only |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row |
| Enter | Open fact in the evidence panel |
| U | Toggle "Used here" |
| / | Find |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
None on this page. Sign-off of a pending fact (Budish on headcount and certifications) is a human act outside the app for now; the page shows who must sign with `PendingApproval` and never offers a button.

## Copy
- Sub-nav label: "Facts registry".
- Rule line above the facts line, on screen (design audit B17): "Reusable numbers come from here; a number from anywhere else shows amber in Draft, unverified rather than wrong."
- Proof labels: "Verified", "External-safe", "Needs verification", "Pending approval: Budish".
- One proof word per fact (cohesion D2, 10-26): a figure check outside this page uses this page's words, "pending sign-off" and "needs verification". From RFPs, the expert page and the reviewer packet read the proof now through `withCurrentProof` (nothing once the fact is settled). Pages that print the stored check without reading the registry (Drafting answers, Document, Today's answer acts, a library entry's cleanup line) keep the sign-off stored with the check, said "(pending sign-off)".

## Open questions
- Should the registry also live under Library (`/content`) since it isn't RFP-specific? IA keeps it in Write; a global route could serve both.
