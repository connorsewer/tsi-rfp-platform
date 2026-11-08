/**
 * Policy values. Every number here is UNAPPROVED. The UI shows them as editable configuration
 * marked "pending approval", never as rules.
 */
import { processWide } from "@/lib/shell/process-wide";

export type PolicyStatus = "pending_approval" | "approved";

export interface PolicyValue<T> {
  value: T;
  status: PolicyStatus;
  approver: string;
  note: string;
  /** D-090. Set when a super admin approved or changed the value on /policy. */
  approved_by?: string;
  approved_at?: string;
  approved_note?: string | null;
}

const pending = <T>(value: T, approver: string, note: string): PolicyValue<T> => ({
  value,
  status: "pending_approval",
  approver,
  note,
});

/** A value its approver settled outside the app, recorded here with who and when (D-090 shows it as approved). */
const approved = <T>(value: T, approver: string, at: string, note: string): PolicyValue<T> => ({
  value,
  status: "approved",
  approver,
  note,
  approved_by: approver,
  approved_at: at,
});

const proposals = {
  intake: {
    /** D-035. Jev's read of an inbound notice (fit, line of business, Canada, RFx type, urgency) counts at or above this. */
    triage_accept: pending(0.8, "Nikki Parker", "Checked on 13 sample notices: clear reads 0.86 to 1.00; a vendor questionnaire read 0.52 fit and was left to the written read."),
  },
  decision: {
    /** D-520 (Signet Lite stop A3): a pursue waits on the Triage checks (D-151). Off by Connor's approval; env TRIAGE_CHECKS_BLOCK=on turns it back. */
    triage_checks_block_pursue: approved(false, "Connor Laughlin", "2026-11-11T16:18:00Z", "Blockers A3, approved on 11 Nov with the Lite stops: the Triage checks become questions and nothing waits on them. Nikki: a missing file or certification never stops TSI from bidding. Confirmed with the Lite order on 13 Nov."),
    /** D-040. Jev's yes/no read that a loss was about a theme (price, incumbent, experience, compliance, approach) counts at or above this. */
    loss_theme_accept: pending(0.7, "Nikki Parker", "Checked on 12 loss reasons: right themes read 0.87 to 0.98, wrong ones at most 0.60."),
    /** D-038. Jev's read of a mandatory gate against the registered facts counts at or above this. */
    gate_judge_accept: pending(0.8, "Nikki Parker", "Checked on 11 gates: clear reads 0.90 to 1.00; a bare SOC 2 requirement read 0.70 and was left to the assessor."),
    /** D-031. An extracted deadline, time zone, solicitation number or issuer is copied onto the RFP when Jev reads its source as supporting it at or above this. */
    field_copy_accept: pending(0.8, "Nikki Parker", "Set when the read-back was built (D-031); no labelled reads yet. Without a fact check nothing is copied; a person confirms the field."),
    /** A file the inventory calls TSI's own earlier response or background reading is left out of extraction only when Jev agrees at or above this. */
    reference_file_accept: pending(0.8, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Without a fact check the file stays in extraction."),
    /** Jev's read of an approved contract answer (exception, accepted, or only described) replaces the keyword guess at or above this. */
    contract_position_accept: pending(0.7, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Below it, or without a read, the keyword guess stands and legal still decides."),
    /** Hours from decision-package publication to a recorded bid decision. */
    decision_sla_hours: pending(48, "Nikki Parker / CRO", "Nikki asked for a deadline; no number is approved."),
    /** Default cap on pre-decision work. Nikki authorizes per RFP. */
    pre_decision_effort_cap_hours: pending(8, "Nikki Parker / CRO", "Vault BR-006: leadership decision required."),
    pre_decision_permitted_task_types: pending(
      ["package_capture", "metadata_extraction", "clarifying_questions"],
      "Nikki Parker / CRO",
      "What may happen before a bid decision.",
    ),
    pre_decision_prohibited_task_types: pending(
      ["external_commitment", "final_submission", "unapproved_pricing_or_legal_exception"],
      "Nikki Parker / CRO",
      "Never before a bid decision.",
    ),
    /** Weights for the decision package re-rank sliders. Sum is not required to be 1. */
    dimension_weights: pending(
      { eligibility: 1.0, attractiveness: 1.0, delivery_feasibility: 1.0 },
      "Nikki Parker / CRO",
      "Equal weights until leadership sets priorities.",
    ),
    /** Jev's read of the result pasted notes state (won, lost, cancelled, no decision) fills the outcome form at or above this; below it the written read's result stands. */
    outcome_read_accept: pending(0.8, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Live reads of 8 notices and notes: every stated result right at 0.92 to 1.00; call notes that state no result read no decision 0.82."),
  },
  tiers: {
    /** Estimated annual value thresholds, USD. Above white_glove_min -> White Glove candidate. */
    white_glove_min_annual_value_usd: pending(1_000_000, "CRO", "Vault support_tiers.yaml: thresholds require leadership approval."),
    automated_max_annual_value_usd: pending(100_000, "CRO", "Same source."),
    /** Complexity levels that push a candidate up a tier. */
    white_glove_complexity: pending(["high", "exceptional"] as const, "CRO", "Proposed trigger from interviews."),
  },
  reading: {
    /** Lite gap review R1. After both reads, a file typed terms keeps only what TSI must act on; contract text is set aside, one press to put back. */
    terms_scope: pending(true, "Connor Laughlin", "Lite gap review: Connor approved the reading rules on 18 Nov (20:43 UTC). A terms file gave 1,665 of 2,382 rows on the PECO walk copy. Rows with a gate, a question, an instruction or a duty on the bidder always stay."),
  },
  drafting: {
    source_support_min: pending(0.8, "Nikki Parker", "Below this: domain review required."),
    freshness_min: pending(0.75, "Nikki Parker", "Below this: content-owner review required."),
    promise_risk_min: pending(0.85, "Nikki Parker / Legal", "Below this: ops or legal review required."),
    /** Jev's calibrated read since D-026; complete answers read 0.86 to 0.96, a missed item about 0.1. */
    requirement_coverage_min: pending(0.8, "Nikki Parker", "Below this: return to drafting. Lowered from the vault's 0.9 when the fact checker took over the read (D-026)."),
    /** TypeSafe cookbook accept line; checked against Saskatchewan answers before the demo. */
    citation_check_accept: pending(0.8, "Connor Laughlin", "Plan §5d. Tuned on the spike."),
    /** D-034: Jev's stale read on a cited source; stale passages read 0.99 to 1.00, current ones at most 0.78. */
    stale_read_accept: pending(0.9, "Nikki Parker", "At or above this a cited source counts as out of date: freshness drops and the content owner reviews."),
    /** D-044: Jev's read that a draft commits TSI; committing drafts read 0.89 to 0.95, the rest at most 0.49. */
    binding_accept: pending(0.8, "Nikki Parker", "At or above this a draft counts as committing TSI (a price, a deadline, a service level, a legal term) and is reviewed first."),
    /** D-014. Library sources Jev scores at or below this (1 to 5) are left out of the drafter's sources. */
    rerank_floor: pending(2, "Nikki Parker", "2 is \"touches the topic but does not answer it\". Set by hand; no labelled reads yet."),
    /** D-124. Jev's read that two questions in one RFP ask for the same thing links them to share an answer at or above this. */
    reworded_accept: pending(0.8, "Nikki Parker", "Checked on one sample RFP; no labelled reads yet."),
    /** D-130. Jev's read that an addendum passage changes a question flags the answer for another look at or above this. */
    addendum_change_accept: pending(0.7, "Nikki Parker", "Set by hand; no labelled reads yet. It only flags; nothing is blocked."),
    /** Promise check: below this Jev read, a commitment is flagged red (not supported at all) instead of amber. */
    promise_red_below: pending(0.2, "Nikki Parker / Legal", "Set by hand; no labelled reads yet."),
    /** D-519 (Signet Lite stop A1): drafting, first drafts included, does not wait for the pursue decision. Env DRAFT_BEFORE_PURSUE=off turns it back. */
    before_pursue: approved(true, "Connor Laughlin", "2026-11-11T16:18:00Z", "Lite decision 9 and the November 11 call: the pursue decision never blocks anything; about 4 in 10 RFPs are not pursued and a draft costs a few dollars, inside the $20 first-drafts cap. Confirmed with the Lite order on 13 Nov."),
    list_holds_draft: approved(false, "Connor Laughlin", "2026-11-11T16:18:00Z", "Blockers A2 with A12 (Lite decision 6, one switch at a time): drafting does not wait on a file's list confirm or on scanned words. A draft whose question changes after it was written is marked and never approved in a batch. Confirmed with the Lite order on 13 Nov."),
    /**
     * D-530 (Signet Lite B4). Off: a partly supported citation, an unreviewed or stale source, low source support and low
     * freshness no longer keep an answer out of Approve clean; a figure not in the registry, an unsettled promise, a
     * restricted source, low coverage and low promise risk still do, as do a blocked or contradicted claim, a blank, a
     * commitment and an answer over the limit. On: every unverified claim and every low score keeps it out, as before.
     */
    clean_strict: approved(false, "Connor Laughlin", "2026-11-16T03:40:00Z", "Blocker B4 (Lite decision 6), the narrower rule Connor approved on 16 Nov: a partly supported citation, an unreviewed or stale source, low source support and low freshness show on the answer's mark and no longer keep it out of Approve clean. A figure not in the registry, an unsettled promise, a restricted source, low coverage and low promise risk still keep it out."),
    /** D-525 (Signet Lite A6): a person's press for a best guess is refused for price, legal, contract, certification, insurance and licence questions. Off: a strict guess, labels and blanks only. */
    best_guess_experts_only: approved(false, "Connor Laughlin", "2026-11-11T16:18:00Z", "Blocker A6 (Lite decision 6, one switch at a time): these questions get a best guess with [To confirm] blanks, never a claimed certification, number or price. Confirmed with the Lite order on 13 Nov."),
    /** D-506: what first drafts may spend on one RFP, every run together: drafts, checks and best guesses. */
    autopilot_cap_usd: approved(20, "Connor Laughlin", "2026-11-11T22:17:00Z", "Connor chose the first switch on 11 Nov: first drafts start once drafting is allowed, for every empty question, with a best guess where the library has nothing, up to $20 per RFP across every run. Env AUTOPILOT=plan starts them only at plan confirm, AUTOPILOT=off turns them off; AUTOPILOT_CAP_USD overrides the cap."),
    /** A suggested place for an instruction on the compliance matrix is kept only when Jev reads it as doing what the instruction requires at or above this. */
    placement_accept: pending(0.5, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Live reads of 10 placements: the five right ones 0.77 to 0.96, the five wrong ones 0.02 to 0.09."),
    /** An addendum's answer is recorded against a question TSI logged only when Jev reads it as answering that question at or above this. */
    addendum_answer_accept: pending(0.5, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Live reads of 8 pairs: answers to TSI's question 0.74 to 0.97, answers to a nearby question 0.09 to 0.39."),
  },
  governance: {
    /** A number check that would go red holds at amber when TypeSafe's confidence in which registry fact the number states is below this. */
    number_pick_confidence_min: pending(0.6, "Connor Laughlin", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Live reads: clear picks 0.9 to 1.0, a 0.86 pick 0.73."),
    /** flag: amber/green/red shown, nothing blocked. reject is off until the registry is populated. */
    number_check_mode: pending<"flag" | "reject">("flag", "Connor Laughlin", "Plan §5b rule 4; review B1."),
    /** D3: certification claims that may never appear as asserted. */
    blocked_certification_claims: pending(
      ["HITRUST certified", "HITRUST CSF certified", "ISO 27001 certified"],
      "Compliance and legal",
      "D3. Connor (2026-09-24): neither HITRUST nor ISO 27001 is held. D-596: an answer may always say TSI aligns with a standard, HITRUST included, then name the controls TSI holds; never that TSI holds one it does not.",
    ),
  },
  sme: {
    /** D-037. Below this, Jev reads a recorded expert reply as not answering everything asked. Complete replies read 0.79 to 0.93, partial ones at most 0.23. */
    reply_answers_min: pending(0.5, "Nikki Parker", "The expert panel shows one line suggesting a follow-up. Nothing is blocked."),
    /** D-037. At or above this, Jev reads the reply as contradicting the linked draft. Contradicting replies read 0.91 to 0.97, agreeing ones at most 0.21. */
    reply_contradicts_accept: pending(0.8, "Nikki Parker", "The expert panel shows one line asking for the answer to be revised. Nothing is blocked."),
    /** D-026. "Fill from domain owners": Jev's subject-area read routes a question the keyword table can't place at or above this. */
    subject_judge_accept: pending(0.6, "Nikki Parker", "Checked on sample questions: clear ones read 0.8 to 1.0, an ambiguous one 0.44 (left unassigned)."),
    /** A drafted answer names the subject area whose owner checks it when Jev reads that subject at or above this. */
    review_subject_accept: pending(0.55, "Nikki Parker", "Set in the fact checker audit (2026-09-27); no labelled reads yet. Live reads of 12 answers: every pick right, the lowest 0.51 (an org chart as company information)."),
    /** D-300, D-343. Working days (Monday to Friday) from the send to the end of the due day. */
    default_question_due_days: pending(3, "Nikki Parker", "Silence is never approval (BR-015)."),
    /** D-018. A review link stops working this many days after it is made. */
    review_link_expiry_days: pending(14, "Connor Laughlin", "Connor confirmed 14 days with D-018 on 2026-09-23. Shown as pending until this page records approvals."),
  },
  library: {
    /**
     * D-023. Months between rechecks of an approved library answer, by subject area; an item
     * tagged with several uses the shortest. Facts that change often (prices, security
     * controls, compliance status, financials) come round twice a year.
     */
    review_cadence_months: pending(
      { default: 12, pricing: 6, information_security: 6, compliance: 6, finance: 6, attachments_and_certifications: 6 } as Record<string, number>,
      "Nikki Parker",
      "Proposed with the value roadmap (item C). A person's recheck restamps the next date.",
    ),
    /** Days ahead a recheck shows in Today, so it can be batched before it falls due. */
    review_due_window_days: pending(14, "Nikki Parker", "Two weeks' notice, batched into one Today item."),
    /**
     * D-048. Most entries one bulk approval may cover; 0 keeps approval one entry at a time.
     * Entries a check flags (out of date, in conflict, folded, no usable answer) never go in bulk.
     */
    bulk_approve_max: pending(100, "Connor Laughlin", "Connor chose bulk with a note (2026-09-24). Each entry still gets its own ledger row under the person who approved it, with their note."),
    /** D-027. Jev's read that one library answer can stand in for another folds them at or above this. The Inbox uses it too. */
    fold_accept: pending(0.85, "Nikki Parker", "Set with the refine pass (D-027); no labelled reads yet."),
    /** D-027. Jev's read that two answers to one question state different facts marks a conflict at or above this. */
    conflict_accept: pending(0.7, "Nikki Parker", "Set with the refine pass (D-027); no labelled reads yet."),
    /** D-051. Jev's read that two entries answer the same buyer question groups them as one family at or above this. */
    family_accept: pending(0.8, "Nikki Parker", "Set with answer families (D-051); no labelled reads yet."),
    /** D-020. Jev's subject-area read on a library entry adds the tag at or above this. */
    topic_accept: pending(0.8, "Nikki Parker", "Set with the tagging pass (D-020); no labelled reads yet."),
    /** D-020. Jev's read that an answer was written for one client demotes it in search at or above this. */
    client_specific_accept: pending(0.7, "Nikki Parker", "Set with the tagging pass; no labelled reads yet."),
    /** D-202. Jev's read that a shared entry holds for every TSI company lets a DebtNext or VetVantage bid draft from it at or above this. */
    company_neutral_accept: pending(0.8, "Nikki Parker", "Set high so a TSI-only answer stays out of a DebtNext bid; no labelled reads yet."),
    /** D-045. Jev's expert-map subject read on a library entry suggests its owner at or above this. */
    subject_accept: pending(0.6, "Nikki Parker", "Matches the expert routing line; no labelled reads yet."),
    /** D-051. A library facts-check red flag shows only when Jev picked the fact at or above this. */
    facts_red_min: pending(0.85, "Nikki Parker", "Set with the facts check (D-051); no labelled reads yet."),
  },
  spend: {
    /** USD per provider for the week, where per_user_usd sets none. Enforced by the gateway; only Connor edits. */
    ceilings_usd: pending(
      { openai: 10, anthropic: 100, azure: 0, google: 0 },
      "Connor Laughlin",
      "OpenAI restricted until IT approval. Env vars OPENAI_SPEND_CEILING_USD / ANTHROPIC_SPEND_CEILING_USD override.",
    ),
    /**
     * D-178 and D-182. Each working writer and super admin sign-in has this much a
     * week, the providers added together, for work they start. OpenAI's pool grows with it: this
     * much times the sign-ins. The env ceiling, when set, still overrides the pool.
     */
    per_user_usd: approved<Partial<Record<"openai" | "anthropic" | "azure" | "google", number>>>({ openai: 20 }, "Connor Laughlin", "2026-10-08T15:12:00Z", "Raised from a flat $10 a week to $20 a person a week."),
    /** D-207. A super admin's day, one amount across every provider. Nikki was cut off at $20 and asked not to be. */
    super_admin_usd: approved(50, "Connor Laughlin", "2026-10-14T15:36:00Z", "Connor's call after Nikki's 14 Oct call: $50, up from the $20 a person has. The pool grows with it."),
    /** D-182. A viewer's week, for read-only Ask. */
    viewer_ask_usd: pending(5, "Connor Laughlin", "Connor's number in D-182 (8 Oct). Viewers read with Ask and change nothing."),
    /** D-182. The share of each provider's pool kept for system work: people's own work stops at the rest. */
    system_reserve_share: pending(0.25, "Connor Laughlin", "Connor's number in D-182 (8 Oct). Extraction, the portal watch, intake and CRM sync run on when people's 75% is used."),
    /** Jev had no meter and no cap. Reads past this in 24 hours are refused and show as "not checked". */
    jev_daily_calls: approved(20000, "Connor Laughlin", "2026-09-25T17:45:00Z", "About five 150-question RFPs of drafting and checks a day. Connor approved it on 25 Sep (audit H13, S4). Env TYPESAFE_DAILY_CALL_LIMIT overrides."),
    /** Share of the daily Jev reads kept for live RFP work: library cleanup and scripts stop when only this share is left. */
    jev_live_reserve: pending(0.25, "Connor Laughlin", "So a library run can never leave drafting and RFP checks unchecked for the day."),
    /** The Jev version every read asks for. Pinned so a TypeSafe release can't move the lines above without anyone deciding to. Env TYPESAFE_MODEL overrides. */
    jev_model: pending("jev-1.13.0", "Connor Laughlin", "Every line was set on jev-1.13. Change it in code after re-running the labelled reads on the new version."),
  },
  retention: {
    /**
     * How long records are kept before the nightly purge (src/lib/retention/purge.ts)
     * removes them. Each one is only counted until it is approved here: nothing is removed under
     * a pending value. The event record, people, the library and uploaded files are never purged
     * (Intake files are kept forever, D-255).
     */
    sessions_days: pending(30, "Connor Laughlin", "Signed-out and expired browser sessions, this many days after they ended. They hold no work, only a hashed token."),
    review_links_days: pending(30, "Connor Laughlin", "Review links nobody answered, this many days after they expired. A link an expert answered is kept with its answer."),
    jobs_days: pending(90, "Connor Laughlin", "Finished background runs, this many days after they ended. What they saved stays where it was saved; a run's summary shown on Settings or Library goes with it."),
    ai_output_days: pending(365, "Connor Laughlin", "The text a model returned, this many days after the call. Who ran it, when, the model, the cost and the prompt's hash stay."),
    export_files_days: pending(180, "Connor Laughlin", "Exported Word and spreadsheet files, this many days after they were made. Exporting again makes a fresh one."),
    closed_rfp_text_days: pending(365, "Connor Laughlin", "The text read out of a closed RFP's files, this many days after it closed. The files themselves stay."),
  },
  ask: {
    /** D-181. A running Ask turn pauses when it has cost this much and asks whether to go on. */
    turn_pause_usd: pending(0.5, "Connor Laughlin", "Connor's number in D-181 (8 Oct), replacing round 1's \"up to $0.10 runs on its own\"."),
  },
  final_qa: {
    /** D-528 (B9, B10, B15, B16): final QA starts by itself when the last question is done, its sign-off note is optional, and the portal checks and open mandatory rows stop the send, not the start or the sign-off. Env FINAL_QA_START=itself turns it on, FINAL_QA_START=press keeps it off. */
    starts_itself: approved(true, "Connor Laughlin", "2026-11-18T02:27:34Z", "Lite plan B9, B10, B15, B16, built on 16 Nov and turned on by Connor on 18 Nov: the last approval or tied file starts final QA, its way back moves it back, the sign-off note is optional, and the portal checks and open mandatory rows are listed on Send instead of holding the start or the sign-off."),
  },
  submission: {
    /** D-529 (B11 to B14), on since 18 Nov: Send lists the checks made at approval and a changed source, not every answer; one Submit check, "Submission instructions read", and an unread addendum; no separate pricing or signed-form rows, since a form the buyer sent is a required file with its own row. D-545: nothing on the list stops the send. Env SEND_CHECKS=all turns it back off. */
    checks_at_approval: approved(true, "Connor Laughlin", "2026-11-18T02:27:34Z", "Lite plan B11 to B14. Connor approved turning it on with the Lite readiness recommendations on 18 Nov. Send lists one Submit check (Submission instructions read), an unread addendum, answers never checked or whose Library source changed after approval, and a missing required file. Nothing on the list stops the send (D-545)."),
  },
  workspace: {
    /** D-619. The team features (Go or no-go, Plan and assign, Buyer Q&A, expert questions, Final QA, the Submit checklist, Debrief, Insights) are hidden and their pages open the Document instead. Their records stay. Env TEAM_FEATURES=on shows them again. */
    team_features: approved(false, "Connor Laughlin", "2026-12-14T15:39:00Z", "Zoom-out review: hide the features the team does not use, with a way to switch them back on. The team uploads the RFP, marks its structure, drafts, exports and uploads the final."),
  },
  export: {
    /** Under each approved answer whose words are still the drafter's (lib/draft/authorship.ts), in the Word export. */
    ai_unedited_line: pending("AI drafted this answer from the sources cited. It was approved without changes to the words.", "Nikki Parker", "G-28. The sentence under each approved, AI-drafted answer the words of which no one changed, in the Word export."),
  },
} as const;

/** The values in force, one object per server process (D-436); `lib/policy/values.ts` lays the decisions over it. */
export const policy: typeof proposals = processWide("policy", () => structuredClone(proposals));

export type Policy = typeof policy;

/** Every entry of the values in force, or, with `proposed`, of the code's own proposals. */
export function policyEntries(source: "in_force" | "proposed" = "in_force"): Array<{ path: string; entry: PolicyValue<unknown> }> {
  const out: Array<{ path: string; entry: PolicyValue<unknown> }> = [];
  for (const [group, values] of Object.entries(source === "proposed" ? proposals : policy)) {
    for (const [key, entry] of Object.entries(values)) {
      out.push({ path: `${group}.${key}`, entry: entry as PolicyValue<unknown> });
    }
  }
  return out;
}
