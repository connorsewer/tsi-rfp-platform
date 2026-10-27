# Decide stage

Decide › Decision, Plan · Wave 2 · Replaces `/rfps/[id]/decision` and `/rfps/[id]/plan`

**Wave 1.** Routes stay at `/decision` and `/plan`; both light Decide in the shared `StageBar`, and the `SubNav` (Decision · Plan) links them. Only `RfpHeader` + `StageBar` change.
**Wave 2.** Folders move to `/rfps/[id]/decide` and `/decide/plan`, with `redirect()` stubs at `/decision` and `/plan`. The Decision body is rebuilt in the vault's section order (UX-DEC-001) as one reading column instead of 17 panels (AUDIT: card soup).

## Job
Put the decision package in front of the decision owner in the order a decision is made, and record the pursue decision, pre-decision work, tier and plan as named acts.

## Users and the act it leads to
Nikki and the decision owner (CRO or LOB lead), once per RFP, with a 48-hour SLA (`PendingApproval`). Acts: record pursue decision (or executive override), authorize pre-decision work, assign tier, approve plan.

## Layout
Decision, with the pursue form open (SGI after the fact: recorded pursue over a needs diligence suggestion):
```
+--------+----------------------------------------------------------+------------------------+
| rail   | RFPs / SGI RFP 26-26 / Decide                      ⌘K    |                        |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Decision: pursue · White glove |
|        | Package [Decide] Write Submit Activity                    | evidence 400           |
|        | [Decision] [Plan]                        [Generate a new version] | run: decision pkg |
|        |----------------------------------------------------------| v1 · reasoning tier    |
|        | 1 System recommendation: needs diligence  (suggested)     | tokens · cost · hash   |
|        |   ▮▮▮ High 0.90 · Suggested tier: white glove · v1       |                        |
|        |   Final decision: pursue, Nikki Parker, Sep 22  Override |                        |
|        | 2 Decide by Sep 24 · SLA 48 h  Pending approval: CRO      |                        |
|        | 3 Candidate blockers and conditions (from 33 gates)       |                        |
|        | 4 Attractiveness  unknown · judge 2.81 of 5               |                        |
|        | 5 Feasibility unknown · 2.38 · 6 Risk high                |                        |
|        | 7 Support tier  · 8 Missing information and assumptions   |                        |
|        | 9 Evidence and audit (runs, events)                       |                        |
|        |----------------------------------------------------------|                        |
|        | What-if weights (nothing saved)  [sliders x4]             |                        |
|        |----------------------------------------------------------|                        |
|        | Record the pursue decision                 (HumanActForm) |                        |
|        | Lane ( ) Standard ( ) Owner pre-decided ( ) Exec override |                        |
|        | Decision ( ) Pursue ( ) Conditional pursue ( ) Needs      |                        |
|        |   diligence ( ) Park ( ) No pursue                        |                        |
|        | Rationale · Conditions accepted · Evidence considered     |                        |
|        | Next action · [Override reason appears on a differing pick]|                       |
|        | Records as Nikki Parker        [Record pursue decision ⌘↵]|                        |
+--------+----------------------------------------------------------+------------------------+
```
- Decision: numbered sections 1 to 9 in a 68ch column; dimension sections are rows, not cards. Forms (pursue, pre-decision, tier) follow in the order they become possible. Records on file render as solid named chips inside their section.
- Plan: header facts, kick-off questions, task `DataTable`, required forms and approvals side by side, milestone timeline, approve form.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | Generate the decision package / a new version | `Button` + `JobStatus` | `ActionButton` | `runDecisionPackage` | Version and time as the facts line; run opens `?ev=run:<ai_run_id>` |
| Above 1 | From the team (D-194) | `TeamNoteList` + `AddPackageNote` | `components/decide/team-notes.tsx` | `teamNotes()`: the convert note from Intake, answers on a routed link, notes added here (`decision.team_note_added`) | The person's words with name, where and date; the package reads them as `owner_input`, fenced. "Add a note for the package" stands alone; the box's legend sits under it. Drawn only with a note or a writer. The go/no-go summary draws the same list after its headline. Decision shows a note's full words; the summary, its link, Word and the CRM note show it cleaned (`outside()` drops lines addressed to an AI), so the two can differ on purpose |
| 1 | Recommendation | text "System recommendation: needs diligence", dashed "suggested" | decision page | `triage_decision_packages.recommended_decision`, `recommendation_confidence`, `recommended_support_tier`, `version`, `executive_summary` | `ConfidenceMeter`; `figure` size is dropped (no 30 px text) |
| 1 | Final decision line | solid chip with name, "Override" Tag | `decisionHistory()` | `bid_decisions`: decision, decision_owner_id, decided_at, override_flag | "Final decision: not yet recorded" when none |
| 2 | Deadline and SLA | text + `PendingApproval` | decision page | `decision_due_at`, `required_decision_owner_id`, `policy.decision.decision_sla_hours` | Consequence line: "After Sep 24 the plan loses 2 of its 30 days." computed from `submission_deadline` |
| 3 | Candidate blockers, conditions | list with `GovernanceChip` suggested | `Dimension` eligibility | `gate_summary.classification`, `blockers`, `conditions`; link "33 gates" to Package › Requirements `?filter=gates` | "Candidate blocker:" wording, never "fails" |
| 4 to 6 | Attractiveness, feasibility, risk | row: level Tag, judge score, factors | `Dimension` | `attractiveness_summary`, `delivery_feasibility_summary`, `risk_summary`, `dimension_scores` | Levels are assessments: neutral Tags, not verdict hues. Factor lines prefixed "Factor", "Concern", "Risk" in words |
| 7 | Tier recommendation | text + `ConfidenceMeter` | tier panel | `latestTierRecommendation()` | "Run the tier recommendation" `Button` (`runTierRecommendation`) when none |
| 8 | Missing information, assumptions | two lists | decision page | `missing_information`, `material_assumptions` | |
| 9 | Evidence and audit | links | new | `ai_runs` for the package, `workflow_events` for decide | Each opens the panel (`run`, `event`) |
| What-if | Weight sliders | `WeightSliders` restyled | `components/decide/weight-sliders.tsx` | `dimension_scores`, `policy.decision.dimension_weights`, `packageJudgeAdapter()` | Label "What-if weights. Nothing is saved and no model runs." |
| Form | Record pursue decision | `HumanActForm` inline | `components/decide/decision-form.tsx` | `submitBidDecision`: decision, decision_source, decision_owner_id, rationale, conditions, decision_package_id, override_reason | See always-human. New fields `next_action`, `evidence_reference_ids` map to existing `bid_decisions` columns |
| Record | Decisions on the record | list, solid chips | decision page | `decisionHistory()` | Both values kept: "Recorded pursue. The system suggested needs diligence." |
| Form | Authorize work before the decision | `HumanActForm` inline | `components/decide/predecision-form.tsx` | `submitPreDecisionAuthorization`: effort_cap_hours, authorized_by, escalation_owner_id | Cap default from policy shown as `PendingApproval`; add required rationale. SGI record: 8 h, decision reached |
| Rail | Confirm tier and plan | pointer | decision page | `latestTierRecommendation()`, `planFor()` | AI plan 3.5: the tier is confirmed with the plan on Plan & assign; the rail shows the suggested tier and links there |
| Plan | Draft the plan (again) | `Button` + `JobStatus` | `ActionButton` | `runPlanGeneration` | Drafted on its own once pursue is recorded. "A new run replaces this plan." |
| Plan | Header facts | definition list | plan page | `issuer_name`, `submission_deadline`, `questions_deadline`, `submission_method`, tier | "Not extracted" for SGI questions deadline |
| Plan | Kick-off questions | ordered list | plan page | `KICKOFF_QUESTIONS` | |
| Plan | Tasks | `DataTable` | plan page | `planFor().tasks`: title, task_type, owner_role, start_at, due_at, effort range, status | SGI: 21 tasks, all not started |
| Plan | Required forms, approvals | lists with `StatePill` | plan page | `required_artifacts`, `REQUIRED_APPROVALS` | "Not recorded" is a neutral pill (was amber) |
| Plan | Timeline | milestone list | plan page | `project_milestones` (8 for SGI) | Deadline row: bold + `flag` icon + "Deadline", not the blocked slab. "Past the deadline" is a neutral warning with icon |
| Plan | Confirm tier and plan | `HumanActForm` inline | `components/decide/confirm-tier-plan-form.tsx` | `submitTierAndPlan`: tier, confirmed_by, override_reason, kickoff_waiver_reason | AI plan 3.5: one act. No preselected tier; override reason on a differing tier; a tier other than the plan's records the tier and redraws the plan. The first-drafts line ends with what the drafts will read (D-194 3d, `DrafterReads`) |

## States
| State | What renders |
|---|---|
| Empty | No package: "No decision package yet. Generate one once extraction has run." with the generate button |
| Loading | Section skeletons for 1 to 3 only |
| AI job running | `JobStatus` "Reading the analysis" on the header; existing version stays readable |
| Error | Job error under the button: "The package didn't generate: <message>" |
| Partial data | A dimension with no factors: "The check found no factors. This does not mean there is no risk." |
| Not decidable | Lifecycle outside `decision_pending` / `work_started_decision_pending`: form replaced by the record and "A decision is recorded only while one is pending." |
| Decided | SGI: section 1 shows the solid pursue chip, Override Tag and both values |
| Permission-limited | Viewer sees "Nikki Parker decides" or the named decision owner, never a disabled form |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous section |
| D | Jump to the pursue form |
| 1 to 5 | Pick a decision in the open form (lanes: Shift+1 to 3) |
| ⌘↵ | Submit the open form |
| E | Expand evidence for the focused section |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Pursue decision, executive override, tier override and pre-decision work authorization (rule 12). The pursue form: evidence summary is sections 1 to 8 above it; the recommendation reads "System recommendation: needs diligence (suggested)" and no `RadioGroup` option is preselected (today `useState(systemRecommendation)` preselects it; fix). Lanes are a required `RadioGroup` mapped to `decision_source`: Standard → `standard_owner_decision`, Owner pre-decided → `owner_pre_decided`, Executive override → `executive_override` (which also requires the executive's name in a `Combobox`). Required: decision, rationale, next action, decision authority (the lane). Optional: conditions accepted, evidence considered (checkboxes over sections 3 to 8). Override reason appears and is required when the pick differs from the recommendation. Actor line "Records as Nikki Parker". Button "Record pursue decision" (or "Record executive override"). Tier and plan: same pattern, one form on Plan & assign, button "Confirm tier and plan" ("Record tier and redraw the plan" when the pick differs from the plan's tier), override reason on a differing tier. Pre-decision: button "Authorize pre-decision work". Plan approval isn't on rule 12 but uses the same shape.

## Copy
- Never "AI says no", "unwinnable" or "TSI can't comply". Use "System recommendation: …", "Final decision: not yet recorded", "Candidate blocker: …".
- Override help: "The package suggests needs diligence. You're recording pursue. Both stay on the record."
- Pre-decision help: "The RFP will read work started, decision pending. It never reads as decided."
- Plan button: "Confirm tier and plan".

## Open questions
- `DECISION_SOURCE` has a fourth value, `committee_decision`, that the vault's three lanes don't name. Show it as a fourth lane or drop it?
- `submitBidDecision` doesn't read `next_action` or `evidence_reference_ids` from the form; both columns exist on `bid_decisions`. The action needs those two fields.
