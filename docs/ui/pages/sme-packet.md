# SME packet

`/r/[review_id]` · Wave 2 · New (no rail, phone-ready at 375 px). Replaces the read-only packet preview at `/review?view=packets` as the thing an SME actually opens.

## Job
Give one SME exactly the item they're asked to confirm, with enough context and evidence to decide safely, and record their disposition against a specific answer version and source snapshot.

## Users and the act it leads to
54 SMEs, occasionally, arriving from a link Nikki copied into her own email (nothing sends, rule 8). Demo: Danielle (Dani) Smathers, Client Audits, asked "Confirmation needed: MFA coverage and service-account exceptions" on SGI 4.01 v2, awaiting response, due Sep 25. The act: one of six reviewer actions (vault UX-REV-001).

## Layout
Phone (375), the designed case:
```
+-------------------------------------+
| TSI RFX · SME review                |
| SGI RFP 26-26 · due Sep 25 (3 days) |
| For Dani Smathers · Info security   |
|-------------------------------------|
| What we need from you               |
| Confirm MFA coverage and service-   |
| account exceptions.                 |
|-------------------------------------|
| Question 4.01 (Appendix E)          |
| "The application/solution/service   |
|  leverages a role-based access      |
|  control (RBAC) se..."  [Show all]  |
|-------------------------------------|
| Proposed answer · version 2         |
| <reading 15/24, full width>         |
| Claims  ✓ Supports 3  ◌ Unverif. 1  |
| [Show sources] (opens bottom drawer)|
|-------------------------------------|
| Changed since last review: none     |
| Character limit: none               |
|-------------------------------------|
| Your decision                       |
| ( ) Approve as accurate and         |
|     deliverable                     |
| ( ) Approve with conditions         |
| ( ) Edit and approve                |
| ( ) Return for clarification        |
| ( ) Mark unsupported / not          |
|     deliverable                     |
| ( ) Ask another domain reviewer     |
| Reason [                          ] |
| Records as Danielle Smathers        |
| [ Record your review ]              |
| Escalates to Nikki Parker if late   |
+-------------------------------------+
```
Desktop (1440): same content in a 68ch centered column, evidence as the right-hand `EvidencePanel` instead of a drawer. No rail, no top bar, no stage bar.

## Elements
| Region | Element | Component | Source | Data | Notes |
|---|---|---|---|---|---|
| Header | RFP, client, deadline | text | new | `rfp_opportunities.rfp_name`, `issuer_name`, `submission_deadline`; packet `due_at` | Due date is the SME's, the RFP deadline is secondary |
| Header | Reviewer and role | text | new | `people.name`, `department`; `domain_owners.domain` | |
| Ask | Requested action | reading text | `reviewerPacket().items[].requested_action` | `sme_questions.subject`, `body` or `response_items.required_domain_reviews` | Sentences, not enum tokens |
| Context | Requirement | reading text + `Collapsible` | `reviewerPacket()` | `requirements.requirement_text`, `source_label`, parent requirement, relevant scope language | Parent question shown when `parent_requirement_id` is set |
| Answer | Proposed answer | reading text | `reviewerPacket()` | `response_items.response_text`, `version` | Citation markers render as `CitationRef` pills, never raw ids (AUDIT) |
| Answer | Claims | `ClaimRow` list + `VerdictRollup` | new | `response_items.claims`, `governance_flags` | Trust and freshness per source via `GovernanceChip` |
| Answer | Sources | `Drawer` (phone) / `EvidencePanel` (desktop) | new | `retrieval_snapshots` for `retrieval_snapshot_id`, `content_items`, `source_references` | `?ev=item:` / `?ev=chunk:` |
| Answer | Changes | `DiffView` | new | `response_items.change_history` vs the version last reviewed | "None" when first review |
| Answer | Flags and limits | text | new | promise-risk flags from `governance_flags`, `requirements.character_limit` | |
| Decide | Record your review | `HumanActForm` (full page, not a sheet) | new | writes a `review_requests` disposition (proposed, not in schema): review_id, response_item_id, version, retrieval_snapshot_id, action, reason, edited_text, conditions, requested_domain, actor, at | Six actions below; `workflow_events` row per record |
| Decide | Edit field | `Textarea` (Tiptap in Wave 2 per components.md) | new | prefilled with the answer | Shown only for "Edit and approve"; change rationale required |
| Decide | Conditions | `Textarea` | new | | Shown only for "Approve with conditions" |
| Decide | Other domain | `Select` | new | `ownedDomains()` | Shown only for "Ask another domain reviewer"; routes via `routeToOwner()` |
| Footer | Escalation | text | new | escalation owner (RFP lead or Nikki) | |

## States
| State | What renders |
|---|---|
| Empty | Invalid or unknown id: "This review link doesn't match an open request. Ask the person who sent it." |
| Loading | Skeleton for header and answer; the form renders last |
| AI job running | Not applicable to the SME. If the answer is being redrafted: "This answer is being updated. Your link will show the new version." and the form hides |
| Error | Record failed: form error text; the typed reason is kept |
| Partial data | No sources on the answer: "No source was recorded for this answer." and "Mark unsupported" is listed first |
| Already recorded | Solid chip "Approved as accurate by Danielle Smathers, Sep 23" and "Change my review" (a new record) |
| Invalidated | Answer changed materially after approval: "Your approval was on version 2. Version 3 changed the answer. Review the change." with the `DiffView` |
| Overdue | "Due Sep 25. This is past due; Nikki Parker has been told." Form stays open |
| Permission-limited | Someone other than the named reviewer opens the link: read-only packet, "Only Danielle Smathers can record this review" |

## Keyboard
Desktop only; phone relies on touch targets of at least 44 px.
| Key | Does |
|---|---|
| 1 to 6 | Pick a reviewer action |
| E | Pick "Edit and approve" and focus the editor |
| S | Show sources |
| ⌘↵ | Record your review |
| ⌘\ | Toggle evidence panel |
| ? | Shortcuts |

## Always-human rule
High-risk compliance and certification claims (rule 12) when the domain is information security, compliance, legal or certifications (Dani's MFA question is information security). `HumanActForm`: evidence summary is the question, answer and claims above; no action preselected; reason required for every action except plain approve, where it's optional; change rationale required for edit and approve; "Records as Danielle Smathers"; button "Record your review". Approval binds to `response_item_id` + `version` + `retrieval_snapshot_id`; a material change afterwards invalidates it (vault rule). Reviewer edits never publish to the library; they can create a content change proposal (content-inbox.md).

## Copy
- Title line "SME review". Section heads: "What we need from you", "The question", "Proposed answer", "Your decision".
- Actions: "Approve as accurate and deliverable", "Approve with conditions", "Edit and approve", "Return for clarification", "Mark unsupported / not deliverable", "Ask another domain reviewer".
- Button "Record your review". Confirmation: "Thanks, Dani. Your review is recorded for version 2."
- Footer: "TSI RFX. Nothing here is sent anywhere; your review stays on this record."

## Open questions
- Resolved 2026-09-22 (DECISIONS.md D-018): see Access below.
- The claims rollup in the wireframe is a placeholder; 4.01 v2's real claim counts come from `response_items.claims`.

## Access (D-018)
Short term, before Entra: a **review link** is the credential, scoped to one thing.
- A new `review_requests` row (contract change, coordinator first): `review_id`, `token_hash`, `target_type` (response_item or content_item), `target_id`, `version`, `retrieval_snapshot_id`, `reviewer_person_id`, `requested_by`, `due_at`, `expires_at` (default 14 days), `status` (open, completed, revoked, expired), `completed_at`.
- The URL is `/r/<token>`: 32 random bytes, stored only as a hash. It opens exactly one item at one version. It can't browse the library, see other RFPs, or be reused after the review is recorded.
- The actor on every act is the `reviewer_person_id` from the request, recorded with `actor_type: user` and `metadata.via: "review_link"`. A forwarded link still records the named reviewer, so the packet shows "You're reviewing as Dani Smathers. Not you? Tell Nikki Parker" above the buttons.
- SMEs can edit: "Edit and approve" saves a new version (answers) or a change proposal (library items). It never publishes to trusted; promotion stays with a custodian (rule 12).
- Nothing sends (rule 8). Nikki copies the link into her own email. Revoke and resend are buttons on Write › SME questions and on the content item.
- Long term: Entra sign-in. The same `/r/<token>` page then requires a signed-in user whose identity matches `reviewer_person_id`; the token becomes a deep link, not a credential. No page changes.
