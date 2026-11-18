# Write › SME questions

`/rfps/[id]/write/sme` · Wave 2 · Replaces the "Ask an expert" block and the "Reviewer packets" view inside `/rfps/[id]/review`

**Wave 1.** No new route. SME questions stay where they are: on `/drafting` (per answer) and `/review#sme` and `/review?view=packets`, which light Write in the shared `StageBar`. Only `RfpHeader` + `StageBar` change.
**Wave 2.** New folder `/rfps/[id]/write/sme`. `/review` redirects to `/write` (Answers); `/review?view=packets` and `/review#sme` redirect here (`?view=packets` kept). Per-answer drafting of a question stays in Write › Answers (write-answers.md); this page is the list across the RFP.

## Job
See every SME question on this RFP in one list, approve each dispatch, copy the body to send by hand, and record the answer when it comes back.

## Users and the act it leads to
Nikki and writers, daily while drafting. Acts: approve a dispatch (a named act, nothing sends), copy the body, record an answer, chase an overdue one. Silence is never approval.

## Layout
```
+--------+-----------------------------------+------------------------------------------+-----------------+
| rail   | RFPs / SGI RFP 26-26 / Write / SME questions                             ⌘K   |                 |
|        | SGI RFP 26-26 · Drafting · Oct 22 20:00 UTC (30 d) · Pursue · White glove       |                 |
|        | Package Decide [Write] Submit Activity                                         | evidence 400    |
|        | [Answers] [SME questions 1] [Library used] [Facts registry]                     | item: 4.01 v2   |
|        |-----------------------------------+------------------------------------------| answer text and |
|        | [Questions][Reviewer packets]     | Confirmation needed: MFA coverage and    | its 3 sources   |
|        | [All 1][Needs approval 0]         | service-account exceptions               |                 |
|        | [Waiting 1][Overdue 0][Answered 0]| (•) Awaiting response · due Sep 25       |                 |
|        |-----------------------------------| To Danielle (Dani) Smathers, Client      |                 |
|        | ● Confirmation needed: MFA cov... | Audits · Information security            |                 |
|        |   4.01 · Dani Smathers · due Sep 25| On 4.01, version 2 [open answer]        |                 |
|        |                                   |------------------------------------------|                 |
|        |                                   | Body (reading 15/24)                      |                 |
|        | list 360                          | More: Copy subject and body C, ...       |                 |
|        |                                   | Dispatch approved by Nikki Parker, Sep 22 |                 |
|        |                                   |------------------------------------------|                 |
|        |                                   | Record their answer                       |                 |
|        |                                   | What did they say? [                   ] |                 |
|        |                                   | Records as Nikki Parker  [Record answer ⌘↵]|                |
+--------+-----------------------------------+------------------------------------------+-----------------+
```
- List (360): `Item` rows; selected row `surface-selected`. D-527: the toolbar's first control is By person (default) or By document. By person draws one group per expert (late first, then most open, then name; "No expert yet" last), each head with the name, department and "N of M answered", and the page line "6 asks to 3 people. 1 answered." under the toolbar. By document is the RFP order with the expert on each row. The status filter narrows the rows under either. In Lite this page is the Sign-off tab.
- Detail: question, routing, linked answer, body, dispatch act, answer act.
- Reviewer packets view: list of people on the left, the packet preview on the right with a link to their `/r/[review_id]` packet.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Sub-nav | Answers, SME questions, Library used, Facts registry | `SubNav` | new | counts: `sme_questions` by rfp | Count is open questions |
| List | View toggle | `ToggleGroup` | `/review` view nav | `?view=packets` | "Questions" / "Reviewer packets" |
| List | Status filter | `ToggleGroup` | new | `sme_questions.status` (`SME_QUESTION_STATUS`) | Needs approval = `pending_dispatch_approval`; Waiting = `approved_for_dispatch`, `awaiting_response`; Overdue; Answered |
| List | Row | `Item` | new | `smeQuestionsFor(db, rfp_id)`: subject, requirement source_label, `people.name`, due_at | `StatePill`, `mine` when the next act is the viewer's. Was `SME_TONE` governance colors |
| Detail | Status and due | `StatePill` + text | `/review` SME block | `status`, `due_at`, `answered_at` via `dueInLabel()` | Overdue is words + `clock-alert`, neutral |
| Detail | Routing line | text | `/review` SME block | `sme_person_id` → `people.name`, `department`; `domain` | Routing note from `routeToOwner()`: primary, backup, or no owner on file |
| Detail | Linked answer | link + `CitationRef` | new | `response_item_id` → `response_items.version`, `requirement_id` | Opens Answers at `?q=<requirement_id>`; panel shows `?ev=item:` of its sources |
| Detail | Body | `reading` text | `/review` SME block | `subject`, `body` | Pre-wrap, 68ch |
| Detail | Copy subject and body | `DropdownMenuItem` in the head's `MoreMenu` (D-358) | `copyQuestion` | subject + body | Shortcut C. Toast "Copied. Send it from your own mail." The same More holds Change due date and Change expert, which open their editor under the head |
| Detail | Approve dispatch | `HumanActForm` inline | `ActionForm` | `approveQuestionDispatch`: sme_question_id | Only when `pending_dispatch_approval`. Starts the clock; sends nothing |
| Detail | Dispatch record | solid chip with name | new | `dispatch_approved_by`, `dispatch_approved_at` | "Dispatch approved by Nikki Parker, Sep 22" |
| Detail | Record answer | `HumanActForm` inline | `ActionForm` | `recordQuestionAnswer`: sme_question_id, answer_text | Hidden once `answer_text` exists; answer shows as reading text with who recorded it |
| Detail | Open SME packet | link | new | `/r/[review_id]` | Shown once a packet exists (sme-packet.md) |
| Header | Draft an SME question | `Button` secondary → `Sheet` | `draftQuestion` form | `draftQuestion`: requirement_id, response_item_id, domain, open_question | For a question not tied to a drafter's open question. Domain `Select` from `ownedDomains()`; `JobStatus` "Drafting" (one model call) |
| Packets | People list | `Item` list | `/review?view=packets` | `reviewersWithPackets()`: name, department, item_count | |
| Packets | Packet preview | read-only sections | `/review?view=packets` | `reviewerPacket()`: items, requested_action, response_text, evidence, due_at, matched_domains | "Open in Answers" per item; "Copy packet link" |

## States
| State | What renders |
|---|---|
| Empty | "No SME questions on this RFP. Draft one from an answer's open questions in Answers." with a link to Answers |
| Filter empty | "Nothing is overdue." (per filter) with "Show all" |
| Loading | List skeleton; detail skeleton |
| AI job running | Draft sheet shows `JobStatus` "Drafting the question"; list gains the row when it lands |
| Error | Draft refused: form error text with the provider message; "Pick the domain that owns this question." when none picked |
| Partial data | No owner on file: "To: no owner on file for Information security. Pick someone before approving." (`routeToOwner()` returned no primary) |
| Overdue | Pill "Overdue", line "Due Sep 25, no answer. The question stays open." |
| Permission-limited | Viewer sees the list and bodies; acts render as "Nikki Parker approves dispatch" |

## Keyboard
| Key | Does |
|---|---|
| J / K | Next or previous question |
| Enter | Focus the detail |
| C | Copy subject and body |
| A | Approve dispatch (opens the form focus) |
| R | Focus "Record answer" |
| P | Toggle Questions / Reviewer packets |
| ⌘↵ | Submit the open form |
| / | Filter list |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
Not a rule 12 item, but rule 8 (nothing sends) governs it. "Approve dispatch" is a `HumanActForm`: evidence summary is the question and the linked answer; actor line "Records as Nikki Parker"; button "Approve dispatch"; result line "Approved. Nothing was sent. Copy the body and send it yourself." Recorded answers never approve the linked answer; approval stays in Answers.

## Copy
- Title from sub-nav: "SME questions". Buttons: "Draft SME question", "Approve dispatch", "Record answer", "Copy packet link". More on the question (D-358): "Copy subject and body", "Change due date", "Change expert".
- Answer label: "What did they say?"
- Help under dispatch: "Approving starts the 3-day clock (Pending approval: Nikki Parker). It doesn't send anything."

## Open questions
- Should "Record answer" let the recorder pick who answered (the SME) when it differs from the routed person?
