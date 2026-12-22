# Today

`/today` (`/` and `/work` redirect here) · Wave 1 · Replaces the `/work` command center table (which moves to `/rfps`, Wave 2)

Prototype: [`../prototypes/today.html`](../prototypes/today.html) · screenshot [`today.png`](../prototypes/today.png)

## Job
Show the viewer every act that's waiting for a person, in the order it's due, with the evidence and the form beside it.

## Users and the act it leads to
Nikki (daily, first screen of the day and between tasks) and writers (filtered to their assignments). Each item leads to one named act: confirm, decide, record, approve, attest, classify, authorize. The act happens here in the detail pane or one click away in its stage.

## Layout

```
┌ rail ┬ top bar: Today ──────────────────────────────────────────── ⌘K ┐
│      ├ queue 420 ─────────────────────┬ detail ────────────────────────┤
│      │ Today                          │ Confirm 11 missing fields      │
│      │ Tuesday, Sep 22 · 8 need you   │ SGI 26-26 · Due Oct 22 · Write │
│      │ [Needs me 8|Waiting 1|Done 0]  │ ⓘ what extraction read, why    │
│      │ Due today                   2  │ ┌ field │ status │ value │ src ┐│
│      │  ▸ Assign an owner…    Today   │ │ …11 rows                      ││
│      │  ▸ Confirm 11 missing… Today ◌11│ └───────────────────────────────┘│
│      │ This week                   4  │ ✓ 8 fields already found  Show │
│      │  ▸ Decide 33 gates   Fri ◌33   │                                 │
│      │  ▸ Recheck 4.01 …   ■1 ⊗1     │                                 │
│      │ Anytime · Waiting on others    │─────────────────────────────────│
│      │ J K move · ↵ open · ⌘↵ record  │ NP Records as Nikki Parker  [Mark rest not stated] [Confirm fields ⌘↵] │
└──────┴────────────────────────────────┴─────────────────────────────────┘
```

Queue: grouped list of acts. Detail: the selected act's evidence and its form, with a sticky action bar. The evidence panel opens over the right side when a citation in the detail is clicked.

## Where acts come from
No new table. A pure function `openActs(db, actorId)` in `src/lib/today/acts.ts` derives acts from current rows on every request (three RFPs and 3,520 items make this cheap; add caching only if it measures slow). Each act: `{ kind, title, objectLabel, rfpId?, dueAt?, group, evidenceSummary, href, formKind }`.

| Kind | Condition | Title | Due | Form in detail pane (Wave 1) |
|---|---|---|---|---|
| `assign_owner` | `rfp_opportunities.opportunity_owner_id` is null on an active RFP | Assign a deal owner and lead | first `project_milestones.planned_at`, else none | `components/work/owner-form.tsx` (`assignOwner` in `src/app/work/actions.ts`; the file stays when `/work` becomes a redirect) |
| `confirm_fields` | `extracted_fields.status` in (missing, ambiguous, conflicting) for the RFP | Confirm N missing fields | next milestone | Batch of `components/extract/confirm-form.tsx` rows plus "Mark not stated" |
| `decide_gates` | `requirement_gates.final_disposition = 'unresolved'` | Decide N candidate gates | milestone whose title mentions gates, else none | Link to Package › Requirements (Gates filter); Wave 2 inline |
| `record_decision` | latest `triage_decision_packages` exists, no `bid_decisions` row; a writer sees it only on an RFP they own, lead or write (Connor 10-21) | Record the pursue decision | `decision_due_at` | Link to Decide; Wave 2 inline `HumanActForm` |
| `assign_tier` | bid decision pursue or conditional, no `support_tier_assignments` | Confirm tier and plan | none | Inline `ConfirmTierPlanForm` once the plan is drafted (AI plan 3.5) |
| `approve_plan` | `lifecycle_state = 'tier_assigned'` and `project_milestones` exist (`approvePlan` in `src/lib/decide/plan.ts` runs only from tier_assigned) | Confirm tier and plan | first milestone | Inline `ConfirmTierPlanForm` |
| `review_answers` | `response_items` latest version in (drafted, needs_domain_review, owner_review) | Review N answers (split: "N with no flags", "N flagged") | first drafting milestone | Link to Write with `?filter=review` |
| `recheck_override` | latest approved version has overridden blocked or red flags (`response_item.approved` event with `overridden_flags`) | Recheck N.NN, approved over flags | "Before export" | Link to Write `?q=` |
| `approve_dispatch` | `sme_questions.status = 'pending_dispatch_approval'` | Approve SME question to <name> | `due_at` | Link to Write › SME questions |
| `attest_package` | `package_completeness_state` not `complete_attested` | Attest the package | none | `components/package/attest-form.tsx` |
| `classify_intake` | `intake_events.state = 'received'`; not on a writer's Today, who gets an item once it is routed to them (Connor 10-21) | Classify N intake items | oldest `received_datetime` + 2 days | Link to `/intake` |
| `routed_intake` | `review_outcome = 'routed'` (D-175, D-176). For the person it was routed to, until they answer: "Decide an intake item routed to you". For whoever routed it: "Send <first> the link" (no link yet), Waiting "<person>: <subject>" (link out), "No answer from <first>" (link past its due), "<first> says pass" (answer back) | link `due_at` (2 days) or `reviewed_at` + 2 days | The intake decision form, for that one item, with the route status and "New link and note" |
| `crm_create` | an RFP converted from Intake with no CRM record, the CRM connected, no "same RFP?" open (D-180); for whoever converted it and its lead | Add this RFP to the CRM | converted + 1 day | Link to the RFP's "Not in the CRM yet" line (`#crm-add`) |
| `authorize_submission` | lifecycle in (final_qa, submission_ready), no active `submission_authorizations` | Authorize submission | `submission_deadline` | Link to Submit › Checklist |
| `record_receipt` | submitted, no `submission_receipts` | Record the submission receipt | deadline + 1 day | Link to Submit › Checklist |
| `library_review` | `content_items.trust_status = 'review_needed'` owned by the actor, or the top-100 target for a custodian | Review N library items / Start the top-100 review | Friday target from settings | Link to `/content?queue=review` |
| `library_review` (a view, X-2) | A `library_views` row assigned to the person by someone else, given or changed in the last 14 days (D-264) | Work your list “name” | Weekly | Link to `/content` with the view's filters |
| `waiting_sme` | `sme_questions.status` in (awaiting_response, overdue) | <Name>: <subject> | `due_at` | Read-only; shows "nothing was sent" |

**Order.** Groups: Late, Due today, This week, Anytime (no due date), Waiting on others. Inside a group: due ascending, then the vault's priority order (deadline risk, late decision with active work, package blocker, critical gate, authorization or receipt, milestone delay, content, informational). No hidden score; the rule is printed in the `?` dialog.

## Elements

| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Queue head | Title "Today", date and counts | `PageHeader` | custom | `openActs()` length, waiting count | "Tuesday, Sep 22 · 8 need you · 1 waiting on others" |
| Queue head | View switch | `toggle-group` | shadcn | `?view=` via nuqs | Needs me, Waiting, Done today (acts recorded today by the actor, from `workflow_events`) |
| Queue | Group headings | plain | | | Sentence case with count |
| Queue | QueueItem | `QueueItem` on `item` | custom | act | Icon per kind (Lucide), title 13/500, object line 12 secondary, due at right (bold when today), `VerdictRollup` where counts exist (unverified count dashed when the verdicts are suggestions) |
| Queue foot | Key hints | `kbd` | shadcn | | J K move, ↵ open, ⌘↵ record, ? all keys |
| Queue foot | Ask field | `AskFoot` (`components/today/ask-foot.tsx`) | custom | | One line under the queue's scroller, so no act moves: "Ask about today's work" as its name and placeholder, and Send. Enter or Send opens Ask in the dock on Today and sends the words as the person's turn; Send on an empty field puts the person in it. No key hint and no ghost; J and K stand down while it has focus, and ⌘↵ there never records the open act |
| Detail | Header: act title, RFP name, deadline, stage pill | `PageHeader`, `StatePill` | custom | | "Open Package › Fields" ghost link top right |
| Detail | Why this is here | plain box on `surface-subtle` | | act.evidenceSummary | For confirm_fields: what extraction read (D-012 trim), from `extraction.requirements_recorded` event metadata |
| Detail | Act form | the existing form component per `formKind` | existing | existing server actions | Restyled with DESIGN.md tokens; server actions unchanged |
| Detail | Action bar | `HumanActForm` footer | custom | actor | "Records as Nikki Parker", secondary act, primary act named for the act |
| Detail | Evidence links | `CitationRef` | custom | source_references | Open the evidence panel, never navigate away |

## States

| State | What renders |
|---|---|
| Empty | "Nothing needs you right now." Below it: the next due date across RFPs and a link to RFPs. No illustration |
| Loading | Queue skeleton: 6 rows of 2 lines; detail pane empty until an item is selected |
| AI job running | Acts that depend on a running job (extraction, decision package, drafting batch) show `JobStatus` in place of the due date and can't be opened into a form ("Extraction running, 3 of 8 windows") |
| Error | Detail pane error block with Retry; queue stays usable |
| Partial data | Missing deadline: due column says "No deadline" and the act sorts into Anytime |
| Permission-limited | Viewer without act rights sees the queue read-only; action bar reads "Nikki Parker records this" |
| Ask open or off | The Ask field isn't drawn while Ask is open (the screen keeps one composer) or while Ask is off; it is hidden, never greyed |
| Act recorded | Item crossfades out of the list (180 ms, none with reduced motion), a toast says "Confirmed 3 fields as Nikki Parker" with Undo when the action supports it, selection moves to the next item |

## Keyboard

| Key | Does |
|---|---|
| J / K | Next / previous act |
| ↵ | Focus the detail form |
| ⌘↵ | Record the open act (runs the primary button) |
| O | Open the act in its stage |
| ⌘\ | Evidence panel |
| 1 / 2 / 3 | Needs me / Waiting / Done today |

## Always-human rule
Today is the front door for every item on `rules.ts` rule 12 that's pending. It never records an act without the form: no one-click approve from the list, no bulk approve across RFPs. The system's recommendation, when an act has one (pursue, tier, gate), shows as a dashed "suggested" chip and is never preselected. The actor line sits above the primary button on every form.

## Copy
Title "Today". Empty: "Nothing needs you right now." Group labels: "Due today", "This week", "Anytime", "Waiting on others". Waiting item suffix: "you approved dispatch, nothing was sent". Toast: "<Act past tense> as <Name>".

## Open questions
- Writers' assignments need `response_items` or `tasks` owner data that isn't populated; until then writers see the same queue filtered by RFP.
