# Governance chip

Pattern file under [DESIGN.md](../../DESIGN.md) v3 (D-295). DESIGN.md rules 1 and 2. The text below moved from DESIGN.md v2 word for word, with the v2 rule numbers kept in brackets (a "rule N" inside the moved text is v2's numbering; DESIGN.md section 7 maps it); where an approved ruling changes it, a **Changing** line says what changes and which PR lands it. Until that PR merges, the app follows the text as written. Where this file and DESIGN.md disagree, DESIGN.md wins and this file is fixed.

- (v2 rule 13) **Dashed edge.** A dashed border means a suggestion waiting on a person and nothing else. Empty inputs, drop zones and placeholders use solid borders.

Hue, icon shape and words each carry the verdict alone, so the chip reads in grayscale and for color-blind users. Render: `docs/ui/decisions/governance.png`.

| Family | Icon (Lucide) | Enum values |
|---|---|---|
| Supports | `circle-check` | citation green; number_check green; trust approved_trusted, approved_with_conditions; gate pass, exception_approved, equivalent_control_accepted |
| Unverified | `circle-dashed` (`rotate-ccw-clock` for stale) | citation amber; number_check amber; trust imported_unreviewed, review_needed, stale; extracted missing, ambiguous; gate unresolved |
| Contradicts | `circle-x` | citation red; number_check red; extracted conflicting; gate fail |
| Blocked | `octagon-x`, filled slab | d3_certification blocked; a refused always-human precondition |
| Out of circulation | `book-open`, `lock`, `arrow-right`, `archive`, `circle-slash`, `circle-minus` | trust reference_only, opportunity_specific, superseded, archived, rejected; gate not_a_gate; extracted not_applicable |

- **Suggested vs decided.** A suggestion from Signet (gate `system_classification`, a recommendation) renders with a dashed edge and white fill plus the word "suggested". A person's decision renders solid with their name. This is how the UI makes "AI proposes, a person disposes" visible without reading, and why a dashed edge means nothing else (rule 13). The same rule covers anything an agent proposes outside a chip: Ask's proposals, plans and evidence, and an MCP agent's proposals, carry the dashed edge until a person decides, then turn solid with that person's name.
- **Roll-up** on a row shows counts in fixed order (blocked, contradicts, unverified, supports), omits zeros, and spells the counts out in its accessible name. Its blocked count is the filled slab, as the chip is (rule 12).
- Labels are words a person says: "Unreviewed", not `imported_unreviewed`; "Not in registry", not `amber`.
