# Policy

`/policy` · Wave 2 (restyle) · Replaces `/policy`

## Job
List every policy value the app runs on, each marked pending approval with the person who must approve it, so nobody mistakes a working default for an approved rule.

## Users and the act it leads to
Nikki, Connor and leadership, occasionally; anyone who clicks a `PendingApproval` marker elsewhere lands on its row here (`/policy#<path>`). The act it leads to is outside the app: an approver signs off and the value changes in `src/config/policy.ts` (`rules.ts` rule 9).

## Layout
```
+--------+-------------------------------------------------------------------------------------+
| rail   | Policy                                                                      ⌘K      |
|        +-------------------------------------------------------------------------------------+
| ADMIN  | Policy                                                                              |
|  Settin| 17 values · all pending approval · 6 approvers                                      |
| >Policy| Group v  Approver v  / Find                                                         |
|        |-------------------------------------------------------------------------------------|
|        | Decision                                                                            |
|        |  Decision SLA               48 hours         Pending approval: Nikki Parker / CRO   |
|        |  Pre-decision effort cap    8 hours          Pending approval: Nikki Parker / CRO   |
|        |  Dimension weights          4 weights ›      Pending approval: ...                  |
|        | Tiers                                                                               |
|        |  White glove minimum value  $1,000,000       Pending approval: CRO                  |
|        | Drafting                                                                            |
|        |  Source support minimum     0.80             Pending approval: Nikki Parker         |
|        | Governance                                                                          |
|        |  Number check mode          Flag             Pending approval: Connor Laughlin      |
|        | SME · Spend                                                                          |
+--------+-------------------------------------------------------------------------------------+
```
- One `DataTable` grouped by the first path segment (decision, tiers, drafting, governance, sme, spend). Note column moves into the row's `HoverCard` so nothing clips at 1440 (AUDIT: Note column cut).

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Facts line | `PageHeader` | policy page lede | `policyEntries()` count, distinct `approver` | Replaces the lede; the "values change in src/config/policy.ts" line moves to the empty-hover help |
| Toolbar | Group, approver filters | `FacetFilter` | new | path prefix, `approver` | URL-synced |
| Toolbar | Find | `InputGroup` | new | path, label | `/` |
| Table | Setting | text | `components/rfp/policy-table.tsx` | path turned into words ("decision.decision_sla_hours" → "Decision SLA") | Mono path in tooltip; row `id` = path for deep links |
| Table | Value | text, tabular | `PolicyTable` | `value` | Units: hours, USD, 0 to 1 thresholds with two decimals; lists render as a count with a `Popover` |
| Table | Status | `PendingApproval` | `PendingApprovalChip` | `status`, `approver` | Neutral dotted marker with `scale` icon, never amber |
| Table | Note | `HoverCard` on the status | `PolicyTable` | `note` | e.g. "Vault BR-006: leadership decision required." |
| Table | Used on | links | new | static map of pages that read the value (e.g. SLA → Decide) | Helps an approver see the effect |

## States
| State | What renders |
|---|---|
| Empty | Not expected; if `policyEntries()` is empty: "No policy values found in src/config/policy.ts." |
| Loading | None; the page is static |
| AI job running | Not applicable |
| Error | Build-time only; a runtime error shows the shell error page |
| Partial data | Value with no note: status marker without hover content |
| Approved value (future) | Status reads "Approved by <name>, <date>" as a solid chip; today none are approved |
| Deep link | `/policy#decision.decision_sla_hours` scrolls to and selects that row |
| Permission-limited | Same for everyone; read-only |

## Keyboard
| Key | Does |
|---|---|
| J / K | Move row |
| Enter | Open the row's note |
| / | Find |
| ? | Shortcuts |

## Always-human rule
None. Approving a policy value happens outside the app. The page makes the pending state impossible to miss and names the approver on every row (rule 9).

## Copy
- Title "Policy". Facts line "17 values · all pending approval · 6 approvers".
- Marker: "Pending approval: <approver>".
- Tooltip on the title: "Configuration, not an approved rule. Values change in src/config/policy.ts."

## Open questions
- Should a policy value's approver be able to record approval in-app (a `HumanActForm`), or does approval stay a code change?
