import { eq } from "drizzle-orm";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { railCounts } from "@/lib/shell/counts";
import { questionStates } from "@/lib/review/question-done";
import { ACT_KINDS, compareActs, doneToday, openActs, REMIND_ROWS, rfpActs, type Act, type Viewer } from "./acts";
import { rfpOpenWork } from "@/lib/rfp/open-work-lines";
import { confirmFieldsDetail, intakeQueue } from "./detail";
import { reviewIntake } from "@/lib/intake/intake";
import { handClose } from "@/lib/rfp/close";
import { settlePastDeadline } from "@/lib/rfp/past-deadline";
import { confirmStageChecks } from "@/lib/ingest/stage-checks";
import { backgroundRunFailed } from "@/lib/shell/background-health";
import { markSectionReady, reopenSection } from "@/lib/write/sections";
import { teamViewer, viewerOf } from "@/lib/today/viewer";
import { personId, actorId } from "@/lib/people/ids";
import { teamPageInstead } from "@/lib/shell/team-features";
import { sentBidsToAdd, setBidSkipped } from "@/lib/library/sent-bids";

const NIKKI = "nikki.parker";
// Noon UTC keeps "today" the same calendar day in every zone from UTC-11 to UTC+11.
const NOW = new Date("2026-09-23T12:00:00.000Z");
const at = (days: number, hour = 12) => new Date(Date.UTC(2026, 8, 23 + days, hour)).toISOString();
const ALL_CHECKS = {
  portal_name: "Testing portal",
  downloadable_files_checked: true,
  questionnaire_sections_checked: true,
  upload_sections_checked: true,
  q_and_a_checked: true,
  addenda_checked: true,
  submission_instructions_checked: true,
  non_downloadable_content_captured: true,
  hidden_tabs_or_sections_checked: true,
  character_limits_checked: true,
  package_complete: true,
  attested_by: NIKKI,
  attested_at: "2026-09-01T00:00:00.000Z",
};

function seed() {
  const db = openDb(":memory:");
  const rfp = (values: Partial<typeof S.rfp_opportunities.$inferInsert>, opts: { checks?: boolean } = {}) => {
    const row = db.insert(S.rfp_opportunities).values({ rfp_name: "Test RFP", issuer_name: "Issuer", opportunity_owner_id: "someone", package_completeness_state: "complete_attested", ...values }).returning().get();
    // D-151: an attested package has its stage checks on the record too, unless a test is about them.
    if (row.package_completeness_state !== "not_started" && opts.checks !== false) db.insert(S.portal_checklists).values({ rfp_id: row.rfp_id, ...ALL_CHECKS }).run();
    return row;
  };

  const dani = db.insert(S.people).values({ name: "Danielle (Dani) Smathers" }).returning().get();

  // One RFP in drafting carries most kinds.
  const sgi = rfp({ rfp_name: "Saskatchewan Government Insurance RFP 26-26", issuer_name: "Saskatchewan Government Insurance", solicitation_number: "26-26", lifecycle_state: "drafting", opportunity_owner_id: null, submission_deadline: at(29) });
  db.insert(S.project_milestones).values([
    { rfp_id: sgi.rfp_id, milestone_type: "kickoff", title: "Kickoff", planned_at: at(0, 15) },
    { rfp_id: sgi.rfp_id, milestone_type: "gates", title: "Gate decisions", planned_at: at(2, 21) },
    { rfp_id: sgi.rfp_id, milestone_type: "drafting", title: "First drafts complete", planned_at: at(16) },
  ]).run();
  db.insert(S.extracted_fields).values([
    { rfp_id: sgi.rfp_id, field_name: "questions_deadline", confidence: 0, status: "missing" },
    { rfp_id: sgi.rfp_id, field_name: "page_limit", confidence: 0, status: "missing" },
    { rfp_id: sgi.rfp_id, field_name: "issuer_name", confidence: 0.9, status: "found", extracted_value: "SGI" },
    { rfp_id: sgi.rfp_id, field_name: "submission_deadline", confidence: 0.9, status: "human_confirmed", confirmed_by: NIKKI },
  ]).run();
  const reqs = ["4.01", "4.02", "4.03"].map((l, i) =>
    db.insert(S.requirements).values({ rfp_id: sgi.rfp_id, ordinal: i, requirement_text: l, normalized_requirement: l, category: "security", source_label: l, mandatory_level: "mandatory" }).returning().get(),
  );
  db.insert(S.requirement_gates).values([
    { rfp_id: sgi.rfp_id, requirement_id: reqs[0].requirement_id, gate_category: "security", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.7 },
    { rfp_id: sgi.rfp_id, requirement_id: reqs[1].requirement_id, gate_category: "security", system_classification: "conditional_candidate", system_rationale: "r", confidence: 0.7 },
    { rfp_id: sgi.rfp_id, requirement_id: reqs[2].requirement_id, gate_category: "security", system_classification: "pass_candidate", system_rationale: "r", confidence: 0.7, final_disposition: "pass" },
  ]).run();
  // 4.01: approved over a blocked and a red flag.
  const approved = db.insert(S.response_items).values({
    rfp_id: sgi.rfp_id, requirement_id: reqs[0].requirement_id, version: 2, response_text: "t", status: "approved", owner_approved_by: NIKKI,
    governance_flags: [
      { kind: "number_check", verdict: "red", claim_text: "TSI has 4,900 employees", detail: '"4,900 employees" is not what the registry says' },
      { kind: "d3_certification", verdict: "blocked", claim_text: "HITRUST certified", detail: "may not be asserted" },
      { kind: "trust_status", verdict: "amber", claim_text: "x", detail: "y" },
    ],
  }).returning().get();
  db.insert(S.workflow_events).values({
    correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "response_item.approved", actor_type: "user", actor_id: NIKKI, event_at: at(-1),
    related_object_type: "response_item", related_object_id: approved.response_item_id,
    metadata: { overridden_flags: ["HITRUST certified"], override_reason: "Compliance confirmed the line comes out." },
  }).run();
  // 4.03: Nikki owns it and nothing is drafted.
  db.update(S.requirements).set({ proposed_domain_owner_id: NIKKI }).where(eq(S.requirements.requirement_id, reqs[2].requirement_id)).run();
  // 4.02: drafted, waiting for review.
  db.insert(S.response_items).values({ rfp_id: sgi.rfp_id, requirement_id: reqs[1].requirement_id, response_text: "t", status: "drafted" }).run();
  db.insert(S.sme_questions).values([
    { rfp_id: sgi.rfp_id, requirement_id: reqs[0].requirement_id, domain: "infosec", sme_person_id: dani.person_id, subject: "Confirmation needed: MFA coverage", body: "b", status: "awaiting_response", dispatch_approved_by: NIKKI, due_at: at(1) },
    { rfp_id: sgi.rfp_id, requirement_id: reqs[1].requirement_id, domain: "infosec", sme_person_id: dani.person_id, subject: "Service accounts", body: "b", status: "pending_dispatch_approval", due_at: at(3) },
  ]).run();
  // D-304: an ask Nikki sent that is due within a day, so Lee's Remind row is hers.
  const lee = db.insert(S.people).values({ name: "Lee Park" }).returning().get();
  db.insert(S.sme_questions).values({ rfp_id: sgi.rfp_id, domain: "infosec", sme_person_id: lee.person_id, subject: "Backups", body: "b", status: "awaiting_response", dispatch_approved_by: NIKKI, due_at: at(0, 18) }).run();

  // Decide stage, one RFP per step.
  const deciding = rfp({ rfp_name: "Deciding", lifecycle_state: "decision_pending", work_started_before_decision: true });
  db.insert(S.triage_decision_packages).values({ rfp_id: deciding.rfp_id, package_completeness_summary: "s", executive_summary: "s", gate_summary: {}, attractiveness_summary: {}, delivery_feasibility_summary: {}, risk_summary: {}, recommended_decision: "needs_diligence", recommended_support_tier: "standard", recommendation_confidence: 0.64, decision_due_at: at(-2) }).run();
  const tiering = rfp({ rfp_name: "Tiering", lifecycle_state: "pursue_approved" });
  db.insert(S.bid_decisions).values({ rfp_id: tiering.rfp_id, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: NIKKI, rationale: "r", system_recommendation: "pursue", next_action: "n" }).run();
  const planning = rfp({ rfp_name: "Planning", lifecycle_state: "tier_assigned" });
  db.insert(S.bid_decisions).values({ rfp_id: planning.rfp_id, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: NIKKI, rationale: "r", system_recommendation: "pursue", next_action: "n" }).run();
  db.insert(S.support_tier_assignments).values({ rfp_id: planning.rfp_id, recommended_tier: "standard", assigned_tier: "standard", assigned_by: NIKKI }).run();
  db.insert(S.project_milestones).values({ rfp_id: planning.rfp_id, milestone_type: "kickoff", title: "Kickoff", planned_at: at(5) }).run();

  // Package and submission.
  rfp({ rfp_name: "Unattested", lifecycle_state: "package_acquisition", package_completeness_state: "not_started", opportunity_owner_id: null });
  rfp({ rfp_name: "Ready to submit", lifecycle_state: "submission_ready", submission_deadline: at(3) });
  // Final QA: one RFP with every question approved, one in QA without a sign-off.
  const approvedRfp = (name: string, lifecycle_state: "drafting" | "final_qa", checks = true) => {
    const r = rfp({ rfp_name: name, lifecycle_state, submission_deadline: at(10) }, { checks });
    const q = db.insert(S.requirements).values({ rfp_id: r.rfp_id, requirement_text: "q", normalized_requirement: "q", category: "security", source_label: "1.01" }).returning().get();
    db.insert(S.response_items).values({ rfp_id: r.rfp_id, requirement_id: q.requirement_id, response_text: "t", status: "approved" }).run();
    return r;
  };
  const qaReady = approvedRfp("QA ready", "drafting");
  // D-151: every question approved, but the Draft checks aren't on the record yet.
  const checksDue = approvedRfp("Checks due", "drafting", false);
  const inQa = approvedRfp("In QA", "final_qa");
  db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: inQa.rfp_id, event_type: "final_qa.started", actor_type: "user", actor_id: NIKKI, previous_state: "drafting", new_state: "final_qa", event_at: at(-1) }).run();
  rfp({ rfp_name: "Submitted", lifecycle_state: "submitted", submission_deadline: at(-3) });
  rfp({ rfp_name: "Closed", lifecycle_state: "lost_closed", opportunity_owner_id: null, package_completeness_state: "not_started" });

  // Intake and library.
  db.insert(S.intake_events).values([
    { source_channel: "shared_mailbox", received_datetime: at(-3), sender_name: "Bonfire" },
    { source_channel: "shared_mailbox", received_datetime: at(0) },
    { source_channel: "shared_mailbox", state: "classified" },
  ]).run();
  db.insert(S.content_items).values([
    { title: "a", content_type: "fact", content_text_or_reference: "a", content_hash: "a", origin: "kb_wiki", trust_status: "review_needed", usage_count: 9, owner_id: "writer.one" },
    { title: "b", content_type: "fact", content_text_or_reference: "b", content_hash: "b", origin: "kb_wiki", trust_status: "approved_trusted", usage_count: 5 },
  ]).run();

  return { db, sgi, deciding, qaReady, inQa , checksDue };
}

describe("openActs", () => {
  it("D-619: with the team features off, no act opens a hidden page", () => {
    const { db } = seed();
    const hiddenHref = (a: Act) => teamPageInstead(a.href.split(/[?#]/)[0], false) !== null;
    const on = openActs(db, teamViewer(), NOW);
    expect(on.some(hiddenHref)).toBe(true);
    vi.stubEnv("TEAM_FEATURES", "off");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const off = openActs(db, teamViewer(), NOW);
    expect(off.filter(hiddenHref)).toEqual([]);
    expect(off.length).toBe(on.filter((a) => !hiddenHref(a) && a.kind !== "assign_owner").length);
  });
  it("D-650: with the team features off, nobody is asked to assign a deal owner and lead", () => {
    const { db } = seed();
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "assign_owner")).toBe(true);
    vi.stubEnv("TEAM_FEATURES", "off");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.kind === "assign_owner")).toEqual([]);
  });
  it("D-619: with the team features off, a bid can still be marked as sent", () => {
    vi.stubEnv("TEAM_FEATURES", "off");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const sent = seed();
    const late = seed();
    const drafting = (s: ReturnType<typeof seed>) => s.db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.lifecycle_state, "drafting")).get()!.rfp_id;
    const [sentId, lateId] = [drafting(sent), drafting(late)];
    const kinds = (s: ReturnType<typeof seed>, id: string) => openActs(s.db, teamViewer(), NOW).filter((a) => a.rfpId === id).map((a) => a.kind);
    sent.db.update(S.rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(S.rfp_opportunities.rfp_id, sentId)).run();
    late.db.update(S.rfp_opportunities).set({ submission_deadline: at(-1) }).where(eq(S.rfp_opportunities.rfp_id, lateId)).run();
    expect(kinds(sent, sentId)).toEqual(["record_receipt"]);
    expect(kinds(late, lateId)).toEqual(["confirm_sent"]);
  });
  it("derives every kind from current rows", () => {
    const { db } = seed();
    // renew_documents needs a library file close to its valid-through date (D-021).
    // recheck_library needs an approved answer past its recheck date (D-023).
    db.insert(S.content_items).values({ title: "Rates", content_type: "fact", content_text_or_reference: "r", content_hash: "r", origin: "kb_wiki", trust_status: "approved_trusted", domain_tags: ["pricing"], last_reviewed_at: "2026-01-02T00:00:00.000Z" }).run();
    // directory_gaps needs a subject area with no backup (D-022).
    const neil = db.insert(S.people).values({ name: "Neil Carter" }).returning().get();
    db.insert(S.domain_owners).values({ person_id: neil.person_id, domain: "information_security", role_type: "primary" }).run();
    db.insert(S.content_items).values({ title: "PCI AOC - TSI - exp 2026-10-10", content_type: "attachment", content_text_or_reference: "c", content_hash: "c", origin: "document_library", metadata: { doc_type: "pci_aoc", entity: "TSI", valid_through: "2026-10-10" } }).run();
    // source_changed needs an open answer whose cited library text a person changed later (D-029).
    const live = db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.lifecycle_state, "drafting")).get()!;
    const fee = db.insert(S.content_items).values({ title: "Fee schedule", content_type: "fact", content_text_or_reference: "f", content_hash: "f", origin: "kb_wiki", trust_status: "approved_trusted" }).returning().get();
    const feeQ = db.insert(S.requirements).values({ rfp_id: live.rfp_id, requirement_text: "Fees?", normalized_requirement: "fees", category: "pricing", kind: "question", ordinal: 99 }).returning().get();
    db.insert(S.response_items).values({ rfp_id: live.rfp_id, requirement_id: feeQ.requirement_id, response_text: "f", status: "drafted", source_content_item_ids: [fee.content_item_id], created_at: "2026-09-01T00:00:00.000Z" }).run();
    db.insert(S.content_item_versions).values({ content_item_id: fee.content_item_id, version: 2, title: "Fee schedule", body: "g", content_hash: "g", actor_id: NIKKI, via: "app", created_at: "2026-09-10T00:00:00.000Z" }).run();
    // review_section and section_returned need a section marked ready, and one reopened by someone else (writer view W1).
    for (const [i, title] of ["Scope", "Pricing"].entries()) {
      const heading = db.insert(S.requirements).values({ rfp_id: live.rfp_id, requirement_text: title, normalized_requirement: title, category: "other", kind: "heading", heading_level: 1, ordinal: 100 + i * 2 }).returning().get();
      const q = db.insert(S.requirements).values({ rfp_id: live.rfp_id, requirement_text: `${title}?`, normalized_requirement: title, category: "other", kind: "question", ordinal: 101 + i * 2 }).returning().get();
      db.insert(S.response_items).values({ rfp_id: live.rfp_id, requirement_id: q.requirement_id, response_text: "Words.", status: "drafted" }).run();
      markSectionReady(db, { rfp_id: live.rfp_id, section_id: heading.requirement_id, actor_id: "neil.carter" });
      if (i === 1) reopenSection(db, { rfp_id: live.rfp_id, section_id: heading.requirement_id, actor_id: NIKKI, reason: "Add the fee table." });
    }
    // expert_verdicts needs a review link an expert completed on a library entry (D-071).
    db.insert(S.review_requests).values({ token_hash: "verdict", target_type: "content_item", target_id: fee.content_item_id, version: 2, reviewer_person_id: neil.person_id, requested_by: NIKKI, expires_at: "2026-12-01T00:00:00Z", status: "completed", completed_at: "2026-09-12T00:00:00.000Z", action: "approve_accurate" }).run();
    // addendum_review needs a file added after the questions were read (D-032).
    const sgiId = db.select().from(S.rfp_opportunities).all().find((r) => r.rfp_name.startsWith("Saskatchewan"))!.rfp_id;
    const addendum = db
      .insert(S.package_items)
      .values({ rfp_id: sgiId, source_type: "email_attachment", original_filename: "Addendum 1.pdf", normalized_display_name: "Addendum 1.pdf", downloaded_or_captured_at: new Date(Date.now() + 60_000).toISOString(), captured_by: NIKKI, storage_reference: "a" })
      .returning()
      .get();
    db.insert(S.document_chunks).values({ package_item_id: addendum.package_item_id, rfp_id: sgiId, ordinal: 0, locator_type: "page", locator_value: "1", text: "Question 4.02 is clarified.", char_count: 27 }).run();
    // agent_request needs an agent's open ask on this person's behalf (D-079).
    db.insert(S.agent_requests).values({ agent_name: "claude", on_behalf_of: NIKKI, kind: "pursue_decision", rfp_id: sgiId, summary: "Record the pursue decision on SGI" }).run();
    // check_freshness needs a Zoho record whose deadline disagrees with the app's (D-088).
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id: sgiId, row: { "Record Id": "z1", "RFP Name": "SGI", "Due Date": "2026-09-14T14:00:00-05:00" } }).run();
    // send_buyer_questions and waiting_buyer need a question for the buyer written, and one sent (D-102).
    db.insert(S.buyer_questions).values([
      { rfp_id: sgiId, question_text: "Is a bid bond required?", asked_by: NIKKI },
      { rfp_id: sgiId, question_text: "Is MFA required for service accounts?", asked_by: NIKKI, status: "sent", sent_by: NIKKI, sent_at: "2026-09-10T00:00:00.000Z" },
    ]).run();
    // pre_bid_meeting needs a pre-bid meeting this week (D-259).
    db.update(S.rfp_opportunities).set({ pre_bid_datetime: at(2) }).where(eq(S.rfp_opportunities.rfp_id, live.rfp_id)).run();
    // confirm_sent needs an open RFP whose deadline passed (D-088).
    const overdue = db.insert(S.rfp_opportunities).values({ rfp_name: "Overdue bid", issuer_name: "Issuer", opportunity_owner_id: "someone", lifecycle_state: "drafting", submission_deadline: at(-2) }).returning().get();
    // crm_match needs a CRM record the sync held back as looking like an RFP here (D-148).
    db.insert(S.workflow_events).values({ correlation_id: overdue.rfp_id, rfp_id: overdue.rfp_id, event_type: "crm.match_suggested", actor_type: "system", actor_id: "crm.sync", metadata: { zoho_record_id: "z9", crm_name: "Overdue bid", crm_issuer: "Issuer" } }).run();
    // background_stalled needs a timer that keeps failing (D-162).
    backgroundRunFailed(db, "portal_watch", new Error("SAM.gov: request failed with status code 401"));
    // routed_intake needs an intake item someone routed to Nikki (D-175).
    // Nikki's People row is one of the fixture people (D-447).
    const routed = db.insert(S.intake_events).values({ source_channel: "shared_mailbox", received_datetime: at(-1) }).returning().get();
    reviewIntake(db, { intake_event_id: routed.intake_event_id, review_outcome: "routed", reviewed_by: "joana.neal", routed_to: NIKKI });
    // crm_create needs an RFP Nikki converted from Intake with no CRM record, and a CRM connection (D-180).
    // buyer_answers_posted needs answers posted tomorrow on an RFP that asked nothing and has no file since (D-259).
    const conv = db.insert(S.rfp_opportunities).values({ rfp_name: "Converted bid", issuer_name: "Buyer", lifecycle_state: "decision_pending", q_and_a_release_datetime: at(1) }).returning().get();
    db.insert(S.intake_events).values({ source_channel: "shared_mailbox", received_datetime: at(-1), review_outcome: "converted_to_rfp_opportunity", reviewed_by: NIKKI, converted_rfp_id: conv.rfp_id }).run();
    // sign_in_locked needs an account ten wrong passwords locked.
    const locked = db.insert(S.people).values({ name: "Mo Lee" }).returning().get();
    db.insert(S.accounts).values({ person_id: locked.person_id, actor_id: "mo.lee", role: "writer", locked_until: at(1) }).run();
    // comment_for_you needs an open comment for Nikki that she hasn't answered (D-204).
    const asked = db.select().from(S.requirements).where(eq(S.requirements.rfp_id, sgiId)).get()!;
    const thread = crypto.randomUUID();
    db.insert(S.answer_comments).values({ comment_id: thread, thread_id: thread, rfp_id: sgiId, requirement_id: asked.requirement_id, body: "Nikki, is this still right?", author_id: "neil.carter", author_name: "Neil Carter", for_person_id: NIKKI }).run();
    // feedback_answered needs an answer on a note Nikki sent that she hasn't opened (D-239).
    const note = db.insert(S.feedback_notes).values({ actor_id: NIKKI, kind: "bug", body: "The gate toggle is missing", via: "button" }).returning().get();
    db.insert(S.feedback_replies).values({ note_id: note.note_id, author_id: "agent.triage", body: "Fixed." }).run();
    // remind_department needs an item Nikki sent a department that is late; waiting_department another not yet due (D-409).
    const dept = (name: string) => db.select().from(S.departments).where(eq(S.departments.name, name)).get()!.department_id;
    const gateRow = (label: string) => db.select().from(S.requirements).where(eq(S.requirements.source_label, label)).get()!.requirement_id;
    db.insert(S.department_asks).values([
      { send_id: "s1", department_id: dept("Finance"), rfp_id: sgiId, requirement_id: gateRow("4.01"), sent_by: NIKKI, due_at: at(-1) },
      { send_id: "s2", department_id: dept("HR"), rfp_id: sgiId, requirement_id: gateRow("4.02"), sent_by: "neil.carter", due_at: at(5) },
    ]).run();
    // record_outcome needs a sent RFP the team worked on whose CRM record already has the result (D-497).
    const sent = db.insert(S.rfp_opportunities).values({ rfp_name: "Sent and won in the CRM", issuer_name: "Prairie Insurance", lifecycle_state: "awaiting_outcome", submission_deadline: at(-3) }).returning().get();
    db.insert(S.package_items).values({ rfp_id: sent.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: NIKKI, storage_reference: "x" }).run();
    db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z-won", rfp_id: sent.rfp_id, status: "Submitted", disposition: "Won" }).run();
    // add_final needs a receipt on the record and no final added (zoom-out step 5).
    db.insert(S.submission_receipts).values({ rfp_id: sent.rfp_id, submitted_by: "writer.one", submitted_at: at(0), submission_method: "email", confirmation_type: "portal_email" }).run();
    const keys = ["CRM_CLIENT_ID", "CRM_CLIENT_SECRET", "CRM_REFRESH_TOKEN"] as const;
    for (const k of keys) process.env[k] = "x";
    const kinds = new Set(openActs(db, teamViewer(), NOW).map((a) => a.kind));
    for (const k of keys) delete process.env[k];
    for (const k of ACT_KINDS) expect(kinds, k).toContain(k);
  });

  it("tells the keeper once when backups aren't running on the live site", () => {
    const { db } = seed();
    const ids = (keeper: boolean) => openActs(db, { ids: [actorId(NIKKI)], keeper }, NOW).map((a) => a.id).filter((id) => id.startsWith("background_stalled"));
    expect(ids(true)).toEqual([]);
    process.env.RAILWAY_ENVIRONMENT_NAME = "production";
    try {
      expect(ids(true)).toEqual(["background_stalled:backups_off"]);
      expect(ids(false)).toEqual([]);
      // A backup that ran and failed is the stalled act's to tell, so it isn't said twice.
      backgroundRunFailed(db, "backup", new Error("The database copy failed its integrity check."));
      expect(ids(true)).toEqual(["background_stalled:app"]);
    } finally {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
    }
  });

  it("asks nothing of a sent RFP but its receipt", () => {
    const { db, sgi: { rfp_id } } = seed();
    const before = openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp_id);
    const liveBefore = railCounts(db, teamViewer(), NOW).rfps;
    expect(before.length).toBeGreaterThan(3);
    // Zoho or a person marks SGI submitted: the fields, gates, reviews and SME asks are moot.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "submitted" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp_id).map((a) => a.kind)).toEqual(["record_receipt"]);
    db.insert(S.submission_receipts).values({ rfp_id, submitted_by: NIKKI, submitted_at: at(0), submission_method: "email", confirmation_type: "portal_email" }).run();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "awaiting_outcome" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    // Zoom-out step 5: then the final the team submitted, until it is added or skipped.
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp_id).map((a) => a.kind)).toEqual(["add_final"]);
    // A receipt from before the Library was seeded asks for nothing: that bid is in the Library already.
    db.update(S.submission_receipts).set({ submitted_at: "2026-09-01T12:00:00.000Z" }).where(eq(S.submission_receipts.rfp_id, rfp_id)).run();
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp_id)).toEqual([]);
    db.update(S.submission_receipts).set({ submitted_at: at(0) }).where(eq(S.submission_receipts.rfp_id, rfp_id)).run();
    setBidSkipped(db, { actor_id: "writer.one", correlation_id: "skip-1", via: "button" }, { rfp_id, skip: true });
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp_id)).toEqual([]);
    // The rail counts what the RFPs list opens on, so a sent bid leaves it too.
    expect(railCounts(db, teamViewer(), NOW).rfps).toBe(liveBefore - 1);
  });

  it("gives a sent bid's final one add-by day, and Today and Sent bids read it late the same way (D-641)", () => {
    const { db } = seed();
    const { rfp_id } = db.insert(S.rfp_opportunities).values({ rfp_name: "Sent bid", issuer_name: "Lakeview Agency", lifecycle_state: "awaiting_outcome", submission_state: "confirmed" }).returning().get();
    db.insert(S.submission_receipts).values({ rfp_id, submitted_by: "writer.one", submitted_at: "2026-10-01T15:00:00.000Z", submission_method: "email", confirmation_type: "portal_email" }).run();
    // A bid sent twice counts from the newer receipt, whichever was recorded first.
    db.insert(S.submission_receipts).values({ rfp_id, submitted_by: "writer.one", submitted_at: "2026-09-24T15:00:00.000Z", submission_method: "email", confirmation_type: "portal_email" }).run();
    const read = (now: Date) => {
      const act = openActs(db, teamViewer(), now).find((a) => a.kind === "add_final" && a.rfpId === rfp_id)!;
      const listed = sentBidsToAdd(db, { now }).find((b) => b.rfp_id === rfp_id)!;
      return { group: act.group, due: act.dueText, add_by: listed.add_by, late: listed.late };
    };
    // A week after the send, through the end of that day.
    expect(read(new Date("2026-10-08T20:00:00.000Z"))).toEqual({ group: "due_today", due: "Today", add_by: "2026-10-08", late: null });
    expect(read(new Date("2026-10-09T14:00:00.000Z"))).toEqual({ group: "overdue", due: "Late 1 day", add_by: "2026-10-08", late: "Late 1 day" });
  });

  it("asks one question of an RFP past its deadline, and settles it three ways (D-088)", () => {
    const { db, sgi } = seed();
    db.update(S.rfp_opportunities).set({ submission_deadline: at(-1) }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === sgi.rfp_id).map((a) => a.kind)).toEqual(["confirm_sent"]);
    expect(settlePastDeadline(db, { rfp_id: sgi.rfp_id, choice: "sent", note: "", actor_id: NIKKI }).ok).toBe(true);
    expect(db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).get()).toMatchObject({ lifecycle_state: "awaiting_outcome", submission_state: "confirmed" });
    expect(openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === sgi.rfp_id)).toEqual([]);

    for (const [choice, state] of [["withdrawn", "withdrawn_closed"], ["no_bid", "no_pursue_closed"]] as const) {
      const r = db.insert(S.rfp_opportunities).values({ rfp_name: choice, issuer_name: "Issuer", lifecycle_state: "drafting", submission_deadline: at(-1) }).returning().get();
      expect(settlePastDeadline(db, { rfp_id: r.rfp_id, choice, note: "", actor_id: NIKKI }).ok).toBe(true);
      expect(db.select().from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, r.rfp_id)).get()?.lifecycle_state).toBe(state);
      // Both are hand closes, so Reopen puts the RFP back.
      expect(handClose(db, r.rfp_id)).toMatchObject({ from: "drafting" });
    }
  });

  it("shows each role only the acts it can complete", () => {
    const { db, sgi } = seed();
    db.update(S.rfp_opportunities).set({ submission_deadline: at(-1) }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    const kinds = (role: "super_admin" | "writer" | "viewer") => new Set(openActs(db, { ids: [actorId(NIKKI)], keeper: role === "super_admin", role }, NOW).map((a) => a.kind));
    // "Did this go out?" is settled by a super admin only.
    expect(kinds("super_admin")).toContain("confirm_sent");
    expect(kinds("writer")).not.toContain("confirm_sent");
    expect(kinds("writer").size).toBeGreaterThan(0);
    // A viewer changes nothing, so only what waits on others shows.
    expect([...kinds("viewer")].every((k) => k === "waiting_sme" || k === "waiting_buyer")).toBe(true);
  });

  it("drops undecided gates from Today once the RFP is pursued", () => {
    const { db } = seed();
    const gate = openActs(db, teamViewer(), NOW).find((a) => a.kind === "decide_gates")!;
    db.insert(S.bid_decisions).values({ rfp_id: gate.rfpId!, decision: "pursue", decision_source: "standard_owner_decision", decision_owner_id: NIKKI, rationale: "r", system_recommendation: "pursue", next_action: "n" }).run();
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "decide_gates" && a.rfpId === gate.rfpId)).toBe(false);
  });

  it("writes titles and object lines in plain words", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    const by = (id: string) => acts.find((a) => a.id.startsWith(id))!;
    expect(by("confirm_fields").title).toBe("Fill 2 missing fields");
    expect(by("confirm_fields").objectLabel).toBe("SGI RFP 26-26 · not stated in the package text");
    expect(by("confirm_fields").counts).toMatchObject({ unverified: 2 });
    expect(by("assign_owner").objectLabel).toBe("SGI RFP 26-26 · kickoff milestone is due today");
    expect(by("decide_gates").title).toBe("Decide 2 gates");
    expect(by("decide_gates").counts).toMatchObject({ unverified: 2, suggested: true });
    expect(by("recheck_override").title).toBe("Recheck 4.01, approved over flags");
    expect(by("recheck_override").objectLabel).toBe("SGI RFP 26-26 · 4,900 employees, HITRUST certified");
    expect(by("recheck_override").counts).toMatchObject({ blocked: 1, contradicts: 1 });
    expect(by("recheck_override").dueText).toBe("Before export");
    expect(by("waiting_sme").title).toBe("Dani Smathers: MFA coverage");
    expect(by("waiting_sme").objectLabel).toContain("you approved dispatch, nothing was sent");
    expect(by("approve_dispatch").title).toBe("Approve expert question to Dani Smathers");
    // A read item still waits on a person, so the classified one counts too.
    expect(by("classify_intake").title).toBe("Decide 3 intake items");
    expect(by("library_review").title).toBe("Continue the top-100 review");
    expect(by("library_review").objectLabel).toBe("Library · 1 of 2 reviewed · 1 to review");
    expect(by("review_answers").href).toMatch(/\/drafting\?filter=review$/);
    expect(by("recheck_override").href).toMatch(/\/drafting\?requirement=/);
  });

  it("counts only entries still in use toward the top-100 review", () => {
    const { db } = seed();
    db.insert(S.content_items).values([
      { title: "Retired", content_type: "atomic_answer", content_text_or_reference: "x", content_hash: "x1", origin: "responsive_export", trust_status: "archived", usage_count: 999 },
      { title: "Folded", content_type: "atomic_answer", content_text_or_reference: "y", content_hash: "y1", origin: "responsive_export", usage_count: 998, metadata: { refine: { duplicate_of: "z" } } },
    ]).run();
    const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "library_review")!;
    expect(act.objectLabel).toBe("Library · 1 of 2 reviewed · 1 to review");
  });

  it("offers an owner the Sent before entries TSI already sent in bids (D-155, D-378)", () => {
    const { db } = seed();
    const [item] = db
      .insert(S.content_items)
      .values({ title: "Sent", content_type: "atomic_answer", content_text_or_reference: "s", content_hash: "s1", origin: "responsive_export", owner_id: "p-owner" })
      .returning()
      .all();
    db.insert(S.shipped_answers).values({ bid_key: "Healthcare 1/Denver", buyer: "Denver", shipped_on: "2026-05-01", kind: "question", question: "q", answer_text: "a", piece_hash: "h", source_file: "f.docx", ordinal: 1, content_item_id: item.content_item_id, match: "same" }).run();
    // One bid is not Sent before; a second one makes it so.
    expect(openActs(db, { ids: [personId("p-owner")], keeper: false }, NOW).find((a) => a.kind === "library_review")?.href ?? "").not.toMatch(/v=sent/);
    db.insert(S.shipped_answers).values({ bid_key: "Healthcare 1/Oakland", buyer: "Oakland", shipped_on: "2026-06-01", kind: "question", question: "q", answer_text: "a", piece_hash: "h2", source_file: "g.docx", ordinal: 2, content_item_id: item.content_item_id, match: "same" }).run();
    const act = openActs(db, { ids: [personId("p-owner")], keeper: false }, NOW).find((a) => a.kind === "library_review")!;
    expect(act.title).toBe("Confirm 1 library item TSI already sent");
    expect(act.href).toBe("/content/review?v=sent&owner=p-owner");
  });

  it("shows a Library view someone else gave a person for two weeks, opening Entries with its filters (X-2)", () => {
    const { db } = seed();
    const [joana] = db.insert(S.people).values({ name: "Joana Neal" }).returning().all();
    const view = (name: string, created_by: string, updated_at: string) =>
      db.insert(S.library_views).values({ name, filters: JSON.stringify({ cleanup: "facts", lob: "ARM" }), assignee_id: joana.person_id, created_by, created_at: updated_at, updated_at }).run();
    view("Stale pricing", NIKKI, at(-3));
    view("Old list", NIKKI, at(-20));
    view("My own", joana.person_id, at(-1));
    const acts = openActs(db, { ids: [personId(joana.person_id)], keeper: false }, NOW).filter((a) => a.id.startsWith("library_review:view:"));
    expect(acts.map((a) => a.title)).toEqual(["Work your list “Stale pricing”"]);
    expect(acts[0].href).toBe("/content?cleanup=facts&lob=ARM");
    expect(acts[0].objectLabel).toBe("Library · Nikki Parker assigned it to you");
  });

  it("keeps the unrouted intake queue and pursue decisions nobody on the RFP owns off a writer's Today (Connor 10-21)", () => {
    const { db, deciding } = seed();
    const kinds = (v: Parameters<typeof openActs>[1]) => openActs(db, v, NOW).map((a) => a.kind);
    const writer = { ids: [actorId("writer.one")], keeper: false, role: "writer" as const };
    expect(kinds(writer)).not.toContain("classify_intake");
    expect(kinds(writer)).not.toContain("record_decision");
    expect(kinds({ ids: [actorId(NIKKI)], keeper: true, role: "super_admin" as const })).toEqual(expect.arrayContaining(["classify_intake", "record_decision"]));
    db.update(S.rfp_opportunities).set({ proposal_writer_ids: ["writer.one"] }).where(eq(S.rfp_opportunities.rfp_id, deciding.rfp_id)).run();
    expect(kinds(writer)).toContain("record_decision");
  });

  it("leaves out closed RFPs, settled gates and the owner act before the package is in", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    expect(acts.filter((a) => a.kind === "attest_package")).toHaveLength(1);
    expect(acts.filter((a) => a.kind === "assign_owner")).toHaveLength(1);
    expect(acts.some((a) => a.rfpName === "Closed")).toBe(false);
  });

  it("groups by due date: late and today, the next seven days, later, no date, waiting", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    const group = (kind: string) => acts.find((a) => a.kind === kind)!.group;
    expect(group("assign_owner")).toBe("due_today");
    expect(group("record_decision")).toBe("overdue"); // two days overdue
    expect(group("decide_gates")).toBe("this_week");
    expect(group("review_answers")).toBe("later");
    expect(group("attest_package")).toBe("anytime");
    expect(group("waiting_sme")).toBe("waiting");
    expect(acts.find((a) => a.kind === "record_decision")!.dueText).toBe("Late 2 days");
    expect(acts.find((a) => a.kind === "assign_owner")!.dueText).toBe("Today");
  });

  it("never ranks the weekly library batch above an RFP act", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    const lib = acts.findIndex((a) => a.kind === "library_review");
    expect(acts[lib].group).toBe("anytime");
    expect(acts[lib].dueText).toBe("Weekly");
    const lastRfp = acts.map((a, i) => (a.rfpId && a.group !== "waiting" ? i : -1)).reduce((m, i) => Math.max(m, i), -1);
    expect(lib).toBeGreaterThan(lastRfp);
  });

  it("orders groups, then due ascending, then the priority rule", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    const order = ["overdue", "due_today", "this_week", "later", "anytime", "waiting"];
    const groups = acts.map((a) => order.indexOf(a.group));
    expect(groups).toEqual([...groups].sort((a, b) => a - b));
    for (let i = 1; i < acts.length; i++) {
      if (acts[i].group !== acts[i - 1].group) continue;
      const prev = acts[i - 1].dueAt ? Date.parse(acts[i - 1].dueAt!) : Infinity;
      const cur = acts[i].dueAt ? Date.parse(acts[i].dueAt!) : Infinity;
      expect(prev).toBeLessThanOrEqual(cur);
    }
    // Same due time (the kickoff): the owner act (deadline risk) comes before confirming fields.
    const ids = acts.map((a) => a.kind);
    expect(ids.indexOf("assign_owner")).toBeLessThan(ids.indexOf("confirm_fields"));
  });

  it("breaks a due-date tie by the printed priority, not by kind", () => {
    const base = { objectLabel: "", rfpId: null, rfpName: null, dueLabel: null, evidenceSummary: "", href: "", formKind: "link", stage: "", dueText: "", dueNow: false, late: false, group: "this_week", dueAt: at(2) } as const;
    const content: Act = { ...base, id: "a", kind: "library_review", title: "a", priority: "content" };
    const gate: Act = { ...base, id: "b", kind: "decide_gates", title: "b", priority: "critical_gate" };
    const deadline: Act = { ...base, id: "c", kind: "record_receipt", title: "c", priority: "deadline_risk" };
    expect([content, gate, deadline].sort(compareActs).map((a) => a.id)).toEqual(["c", "b", "a"]);
    const earlier: Act = { ...content, id: "d", dueAt: at(1) };
    expect([gate, earlier].sort(compareActs).map((a) => a.id)).toEqual(["d", "b"]);
  });

  it("gives a non-custodian only the library items they own", () => {
    const { db } = seed();
    const acts = openActs(db, viewerOf({ actor_id: "writer.one" }), NOW).filter((a) => a.kind === "library_review");
    expect(acts.map((a) => a.title)).toEqual(["Review 1 library item"]);
    expect(openActs(db, viewerOf({ actor_id: "writer.two" }), NOW).some((a) => a.kind === "library_review")).toBe(false);
  });

  it("feeds the rail count with everything but the waiting items", () => {
    const { db } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    expect(railCounts(db, teamViewer(), NOW).today).toBe(acts.filter((a) => a.group !== "waiting").length);
  });

  it("drops an act once the row behind it changes", () => {
    const { db, sgi } = seed();
    db.update(S.rfp_opportunities).set({ opportunity_owner_id: NIKKI }).run();
    const acts = openActs(db, teamViewer(), NOW);
    expect(acts.some((a) => a.kind === "assign_owner")).toBe(false);
    expect(confirmFieldsDetail(db, sgi.rfp_id).open.map((f) => f.name)).toEqual(["questions_deadline", "page_limit"]);
    expect(confirmFieldsDetail(db, sgi.rfp_id).confirmedBy.get(NIKKI)).toBe(1);
  });
});

describe("owners and final QA", () => {
  it("lists the actor's assigned questions that have no draft", () => {
    const { db } = seed();
    const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "draft_assigned")!;
    expect(act.title).toBe("Draft 1 question assigned to you");
    expect(act.objectLabel).toBe("SGI RFP 26-26 · 4.03");
    expect(act.href).toMatch(/\/drafting\/document\?a=[0-9a-f-]+$/);
    expect(openActs(db, viewerOf({ actor_id: "writer.two" }), NOW).some((a) => a.kind === "draft_assigned")).toBe(false);
  });

  it("asks for a writer while drafting questions have none, in the RFP's one row for work nobody holds (D-302, D-481 step 3)", () => {
    const { db, sgi } = seed();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    db.update(S.requirements).set({ proposed_domain_owner_id: null }).where(eq(S.requirements.rfp_id, sgi.rfp_id)).run();
    const n = db.select().from(S.requirements).all().filter((r) => r.rfp_id === sgi.rfp_id && r.kind === "question").length;
    const noWriter = (a: Act) => a.kind === "open_line" && a.rfpId === sgi.rfp_id && !!a.lines?.includes("questions_approved:nobody");
    const act = openActs(db, teamViewer(), NOW).find(noWriter)!;
    expect(act.id).toBe(`open_line:${sgi.rfp_id}:team`);
    const notDone = questionStates(db, sgi.rfp_id).filter((q) => !q.done).length;
    expect(n).toBeGreaterThan(notDone - 1);
    expect(act.evidenceSummary).toContain(`Assign someone: ${notDone === 1 ? "1 question has" : `${notDone} questions have`} no writer.`);
    expect(act.title).toMatch(/^\d+ things? to do before the send$/);
    expect(act.href).toBe(`/rfps/${sgi.rfp_id}/overview#ov-open`);
    // A writer not on the RFP doesn't see it; one named on it does.
    const two = { ids: [actorId("writer.two")], keeper: false, role: "writer" as const };
    expect(openActs(db, two, NOW).some(noWriter)).toBe(false);
    db.update(S.rfp_opportunities).set({ rfp_lead_id: "writer.two" }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    expect(openActs(db, two, NOW).some(noWriter)).toBe(true);
    db.update(S.requirements).set({ proposed_domain_owner_id: NIKKI }).where(eq(S.requirements.rfp_id, sgi.rfp_id)).run();
    expect(openActs(db, teamViewer(), NOW).some(noWriter)).toBe(false);
  });

  it("offers Start when every question is approved and Sign off while in QA", () => {
    const { db, qaReady, checksDue, inQa } = seed();
    const acts = openActs(db, teamViewer(), NOW);
    // Checks are records, not gates (Connor, 18 Nov): open Draft checks are a warning on Start, never a reason to hide it.
    const start = acts.filter((a) => a.kind === "start_final_qa");
    expect(start.map((a) => a.rfpId).sort()).toEqual([qaReady.rfp_id, checksDue.rfp_id].sort());
    expect(start.find((a) => a.rfpId === checksDue.rfp_id)!.evidenceSummary).toMatch(/Still open on .*: \d+ things?\. The record keeps (it|them), and the list on the Overview has (it|them)\./);
    const signOff = acts.find((a) => a.kind === "sign_off_final_qa")!;
    expect(signOff).toMatchObject({ rfpId: inQa.rfp_id, title: "Sign off final QA", objectLabel: "In QA · started by you" });
    expect(signOff.href).toMatch(/\/review\/final-qa$/);
  });

  it("shows one Done today line per batch of owner changes", () => {
    const { db, sgi } = seed();
    const ev = (correlation_id: string) => ({ correlation_id, rfp_id: sgi.rfp_id, event_type: "requirement.owner_assigned" as const, actor_type: "user" as const, actor_id: NIKKI, event_at: at(0, 10) });
    db.insert(S.workflow_events).values([ev("owners-a"), ev("owners-a"), ev("owners-a"), ev("owners-b")]).run();
    expect(doneToday(db, NIKKI, NOW).map((d) => d.title)).toEqual(["Assigned a question's writer", "Assigned writers to 3 questions"]);
  });

  it("puts the portal-check lines in the RFP's one row for work nobody holds, never a row each (D-151, D-481 step 3, Design 18 Nov)", () => {
    // Every portal check on, as before D-529, so the Draft checks are a line here.
    vi.stubEnv("SEND_CHECKS", "all");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { db, checksDue } = seed();
    const mine = () => openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === checksDue.rfp_id);
    const portal = () => rfpOpenWork(db, checksDue.rfp_id, { now: NOW }).lines.filter((l) => ["draft_checks", "review_checks", "addenda_read", "submit_checks"].includes(l.check));
    const team = () => mine().find((a) => a.id === `open_line:${checksDue.rfp_id}:team`);
    expect(portal().some((l) => l.check === "draft_checks")).toBe(true);
    for (const l of portal()) expect(team()!.lines).toContain(l.key);
    expect(mine().filter((a) => portal().some((l) => a.title === l.words))).toEqual([]);
    expect(portal().find((l) => l.check === "draft_checks")!.words).toBe("2 Draft checks to confirm.");

    confirmStageChecks(db, { rfp_id: checksDue.rfp_id, stage: "draft", keys: ["questionnaire_sections_checked", "upload_sections_checked"], actor_id: NIKKI });
    expect(team()?.lines ?? []).not.toContain("draft_checks");
  });

  it("asks for the Triage checks before the decision only, and says when there is no portal (D-151)", () => {
    const { db } = seed();
    const fresh = db.insert(S.rfp_opportunities).values({ rfp_name: "By email", issuer_name: "Issuer", lifecycle_state: "decision_pending", submission_method: ["email"] }).returning().get();
    // With no files the act asks for them first.
    expect(openActs(db, teamViewer(), NOW).find((a) => a.kind === "attest_package" && a.rfpId === fresh.rfp_id)!.title).toBe("Add the RFP's files");
    db.insert(S.package_items).values({ rfp_id: fresh.rfp_id, source_type: "manual_upload", normalized_display_name: "RFP.pdf", captured_by: "t", storage_reference: "x" }).run();
    // D-520: by default the checks are a question to check, below the blockers, and nothing waits on them.
    const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "attest_package" && a.rfpId === fresh.rfp_id)!;
    expect(act).toMatchObject({ title: "Check the downloadable files", objectLabel: "By email · downloadable files", priority: "content" });
    expect(act.evidenceSummary).toMatch(/submitted by email, so there are no portal checks/);
    expect(act.evidenceSummary).not.toMatch(/waits/);
    // With the switch turned back, a pursue waits on them as before.
    vi.stubEnv("TRIAGE_CHECKS_BLOCK", "on");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const blocking = openActs(db, teamViewer(), NOW).find((a) => a.kind === "attest_package" && a.rfpId === fresh.rfp_id)!;
    expect(blocking).toMatchObject({ title: "Confirm the Triage checks", priority: "package_blocker" });
    expect(blocking.evidenceSummary).toMatch(/A pursue decision waits on it\./);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "drafting" }).where(eq(S.rfp_opportunities.rfp_id, fresh.rfp_id)).run();
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "attest_package" && a.rfpId === fresh.rfp_id)).toBe(false);
  });

  it("holds the authorize act in final QA until the sign-off", () => {
    const { db, inQa } = seed();
    const authorizeIn = () => openActs(db, teamViewer(), NOW).some((a) => a.kind === "authorize_submission" && a.rfpId === inQa.rfp_id);
    expect(authorizeIn()).toBe(false);
    db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: inQa.rfp_id, event_type: "final_qa.signed_off", actor_type: "user", actor_id: NIKKI, reason: "Checked.", event_at: at(0, 1) }).run();
    expect(authorizeIn()).toBe(true);
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "sign_off_final_qa")).toBe(false);
  });

  it("shows Authorize beside open Submit checks, never in their place, with what is open as a warning (D-545, D-481 step 3)", () => {
    const { db } = seed();
    const ready = db.insert(S.rfp_opportunities).values({ rfp_name: "Ready", issuer_name: "Issuer", lifecycle_state: "submission_ready", opportunity_owner_id: NIKKI, submission_method: ["portal"] }).returning().get();
    const acts = openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === ready.rfp_id);
    expect(acts.find((a) => a.id === `open_line:${ready.rfp_id}:team`)!.lines).toContain("submit_checks");
    const authorize = acts.find((a) => a.kind === "authorize_submission")!;
    expect(authorize.evidenceSummary).toMatch(/Still open on .+: \d+ things?\. The record keeps (it|them)/);
  });
});

it("a press on one RFP never reads another RFP's answers again, and shows on the list at once", () => {
  const db = openDb(":memory:");
  const [pressed, other] = ["Pressed", "Other"].map((name) => {
    const { rfp_id } = db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: name, lifecycle_state: "drafting", submission_deadline: at(20) }).returning().get();
    const { requirement_id } = db.insert(S.requirements).values({ rfp_id, ordinal: 1, requirement_text: "How?", normalized_requirement: "how", category: "service", kind: "question" }).returning().get();
    const { response_item_id } = db.insert(S.response_items).values({ rfp_id, requirement_id, response_text: "So.", status: "drafted" }).returning().get();
    return { rfp_id, response_item_id };
  });
  const toReview = () => openActs(db, teamViewer(), NOW).filter((a) => a.kind === "review_answers").map((a) => a.rfpId);
  expect(toReview().sort()).toEqual([pressed.rfp_id, other.rfp_id].sort());

  db.update(S.response_items).set({ status: "approved", owner_approved_by: "a.writer", owner_approved_at: at(0) }).where(eq(S.response_items.response_item_id, pressed.response_item_id)).run();
  const sent = vi.spyOn(db.$client, "prepare");
  onTestFinished(() => sent.mockRestore());
  expect(toReview()).toEqual([other.rfp_id]);
  rfpActs(db, teamViewer(), pressed.rfp_id, NOW);
  const reads = sent.mock.calls.filter(([q]) => /^select [^(]*("governance_flags"|"source_content_item_ids")[^(]* from "response_items" where /.test(q));
  expect(reads).toHaveLength(1);
});

describe("recheck_override", () => {
  it("still asks for a recheck when a later version was approved over flags before its checks ran", () => {
    const { db, sgi } = seed();
    const req = db.select().from(S.requirements).all().find((r) => r.source_label === "4.01")!;
    const v3 = db.insert(S.response_items).values({ rfp_id: sgi.rfp_id, requirement_id: req.requirement_id, version: 3, response_text: "t", status: "approved", governance_flags: [] }).returning().get();
    db.insert(S.workflow_events).values({
      correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "response_item.approved", actor_type: "user", actor_id: NIKKI, event_at: at(0, 1),
      related_object_type: "response_item", related_object_id: v3.response_item_id, metadata: { overridden_flags: ["HITRUST certified"] },
    }).run();
    const act = openActs(db, teamViewer(), NOW).find((a) => a.kind === "recheck_override")!;
    expect(act.id).toBe(`recheck_override:${v3.response_item_id}`);
    expect(act.objectLabel).toBe("SGI RFP 26-26 · HITRUST certified");
    expect(act.counts).toBeUndefined();
  });

  it("drops once the latest approval overrode nothing", () => {
    const { db, sgi } = seed();
    const req = db.select().from(S.requirements).all().find((r) => r.source_label === "4.01")!;
    const v3 = db.insert(S.response_items).values({ rfp_id: sgi.rfp_id, requirement_id: req.requirement_id, version: 3, response_text: "t", status: "approved" }).returning().get();
    db.insert(S.workflow_events).values({ correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "response_item.approved", actor_type: "user", actor_id: NIKKI, related_object_type: "response_item", related_object_id: v3.response_item_id }).run();
    expect(openActs(db, teamViewer(), NOW).some((a) => a.kind === "recheck_override")).toBe(false);
  });
});

describe("doneToday", () => {
  it("lists what the actor recorded since midnight, not the system and not yesterday", () => {
    const { db, sgi } = seed();
    db.insert(S.workflow_events).values([
      { correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "extraction.field_confirmed", actor_type: "user", actor_id: NIKKI, event_at: at(0, 10), metadata: { field_name: "page_limit" } },
      { correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "rfp.owner_assigned", actor_type: "user", actor_id: NIKKI, event_at: at(0, 11) },
      { correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", event_at: at(0, 11) },
      { correlation_id: "c", rfp_id: sgi.rfp_id, event_type: "rfp.owner_assigned", actor_type: "user", actor_id: "someone.else", event_at: at(0, 11) },
    ]).run();
    const done = doneToday(db, NIKKI, NOW);
    expect(done.map((d) => d.title)).toEqual(["Assigned a deal owner and lead", "Confirmed page limit"]);
    expect(done[0].objectLabel).toBe("SGI RFP 26-26");
  });

  it("narrows to a signed-in person's own acts with Mine, and keeps the upkeep for keepers (D-089)", () => {
    const { db, sgi } = seed();
    const maya = db.insert(S.people).values({ name: "Maya Chen" }).returning().get();
    const viewer = { ids: [personId(maya.person_id), actorId("maya.chen")], keeper: false };
    // Nothing is Maya's until she leads an RFP or owns a question.
    expect(openActs(db, viewer, NOW).filter((a) => a.mine)).toEqual([]);
    db.update(S.rfp_opportunities).set({ rfp_lead_id: maya.person_id }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    db.insert(S.requirements).values({ rfp_id: sgi.rfp_id, requirement_text: "Describe your escalation path.", normalized_requirement: "escalation", category: "service", kind: "question", ordinal: 98, proposed_domain_owner_id: maya.person_id }).run();
    const acts = openActs(db, viewer, NOW);
    const mine = acts.filter((a) => a.mine);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((a) => a.rfpId === sgi.rfp_id)).toBe(true);
    expect(acts.some((a) => a.kind === "draft_assigned" && a.mine)).toBe(true);
    // The keeper's upkeep (directory gaps, freshness) is a keeper's alone.
    expect(acts.some((a) => a.kind === "directory_gaps")).toBe(false);
    // The team queue reads as before.
    expect(openActs(db, teamViewer(), NOW).map((a) => a.id)).toEqual(openActs(db, { ids: [actorId(NIKKI)], keeper: true }, NOW).map((a) => a.id));
  });

  it("counts an RFP's writers as theirs on Today, like its lead and owner", () => {
    const { db, sgi } = seed();
    const joana = db.insert(S.people).values({ name: "Joana Neal" }).returning().get();
    const viewer = { ids: [personId(joana.person_id), actorId("joana.neal")], keeper: false };
    expect(openActs(db, viewer, NOW).some((a) => a.mine)).toBe(false);
    db.update(S.rfp_opportunities).set({ proposal_writer_ids: [joana.person_id] }).where(eq(S.rfp_opportunities.rfp_id, sgi.rfp_id)).run();
    const mine = openActs(db, viewer, NOW).filter((a) => a.mine);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((a) => a.rfpId === sgi.rfp_id)).toBe(true);
  });

  it("puts an intake item routed to someone on their Today alone, until they decide it (D-175)", () => {
    const { db } = seed();
    const lucien = db.insert(S.people).values({ name: "Lucien Shnayderman" }).returning().get();
    const viewer = { ids: [personId(lucien.person_id), actorId("lucien.shnayderman")], keeper: false };
    const item = db.select().from(S.intake_events).all()[0];
    reviewIntake(db, { intake_event_id: item.intake_event_id, review_outcome: "routed", reviewed_by: NIKKI, routed_to: lucien.person_id });
    const routed = openActs(db, viewer, NOW).find((a) => a.kind === "routed_intake");
    expect(routed?.id).toBe(`routed_intake:${item.intake_event_id}`);
    expect(routed?.mine).toBe(true);
    expect(routed?.formKind).toBe("classify_intake");
    expect(routed?.evidenceSummary).toContain("routed this to you");
    // The router keeps it too (D-176), as theirs to send on, and it left the shared queue.
    expect(openActs(db, teamViewer(), NOW).find((a) => a.kind === "routed_intake")?.title).toMatch(/^Send Lucien the link/);
    expect(openActs(db, teamViewer(), NOW).find((a) => a.kind === "classify_intake")?.title).toBe("Decide 2 intake items");
    // The person it went to walks just that item, with no suggestion carried over.
    const [only] = intakeQueue(db, [item.intake_event_id]);
    expect(only.id).toBe(item.intake_event_id);
    expect(only.suggestedOutcome).toBeNull();
    // A viewer can't decide it, so it doesn't show for one.
    expect(openActs(db, { ...viewer, role: "viewer" as const }, NOW).some((a) => a.kind === "routed_intake")).toBe(false);
    // Once Lucien decides, it's gone.
    reviewIntake(db, { intake_event_id: item.intake_event_id, review_outcome: "parked", reviewed_by: "lucien.shnayderman" });
    expect(openActs(db, viewer, NOW).some((a) => a.kind === "routed_intake")).toBe(false);
  });

});

/**
 * D-469: an RFP page works out its own RFP's acts, not every open RFP's. The acts must be exactly the ones
 * Today has for that RFP, for every viewer: the same rows, the same words, the same order.
 */
function seedWide() {
  const s = seed();
  const { db, sgi, qaReady } = s;
  const rfp = (values: Partial<typeof S.rfp_opportunities.$inferInsert>) =>
    db.insert(S.rfp_opportunities).values({ rfp_name: "Other RFP", issuer_name: "Issuer", lifecycle_state: "drafting", submission_deadline: at(20), ...values }).returning().get();
  // Left out by the gate: a closed RFP, one tracked only in the CRM, and someone else's practice RFP.
  const closed = rfp({ rfp_name: "Closed RFP", lifecycle_state: "lost_closed" });
  const tracked = rfp({ rfp_name: "CRM only RFP" });
  db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z-1", rfp_id: tracked.rfp_id }).run();
  const practice = rfp({ rfp_name: "Practice RFP" });
  db.insert(S.practice_rfps).values({ rfp_id: practice.rfp_id, actor_id: "someone.else" }).run();
  // Seven experts with late asks from Nikki, more than the Remind rows hold; the first has asks on two RFPs.
  const experts = Array.from({ length: REMIND_ROWS + 2 }, (_, i) => db.insert(S.people).values({ name: `Expert ${i + 1}` }).returning().get());
  for (const [i, e] of experts.entries()) {
    for (const on of i === 0 ? [sgi, qaReady] : [sgi]) {
      db.insert(S.sme_questions).values({ rfp_id: on.rfp_id, domain: "security", sme_person_id: e.person_id, subject: `Ask ${i + 1}`, body: "Please answer.", status: "awaiting_response", dispatch_approved_by: NIKKI, due_at: at(-2) }).run();
    }
  }
  return { ...s, closed, tracked, practice };
}

describe("rfpActs (D-469)", () => {
  it("gives each RFP exactly the acts Today has for it, for every viewer", () => {
    const { db } = seedWide();
    const ids = db.select({ id: S.rfp_opportunities.rfp_id }).from(S.rfp_opportunities).all().map((r) => r.id);
    const viewers: Viewer[] = [teamViewer(), viewerOf({ actor_id: "someone" }), viewerOf({ actor_id: "someone.else" }), { ids: [actorId(NIKKI)], keeper: false, role: "writer" }, { ids: [actorId(NIKKI)], keeper: false, role: "viewer" }];
    let compared = 0;
    for (const v of viewers) {
      const all = openActs(db, v, NOW);
      for (const id of ids) {
        const want = all.filter((a) => a.rfpId === id);
        expect(rfpActs(db, v, id, NOW)).toEqual(want);
        compared += want.length;
      }
    }
    // The seed must reach the hard cases, or the equality above proves little.
    const team = openActs(db, teamViewer(), NOW);
    expect(team.some((a) => a.id === "remind_expert:more")).toBe(true);
    expect(compared).toBeGreaterThan(20);
  });

  it("reads the same number of statements for one RFP with 1 open RFP and with 10", () => {
    const { db, sgi } = seedWide();
    const client = (db as unknown as { $client: { prepare: (q: string) => unknown } }).$client;
    const count = () => {
      const prepare = client.prepare.bind(client);
      let n = 0;
      client.prepare = (q: string) => (n++, prepare(q));
      rfpActs(db, teamViewer(), sgi.rfp_id, NOW);
      client.prepare = prepare;
      return n;
    };
    // The first reads fill memos that later reads skip (the library's is keyed on the connection's
    // change count); measure settled reads only.
    const settled = () => (count(), count(), count());
    const before = settled();
    for (let i = 0; i < 9; i++) {
      const more = db.insert(S.rfp_opportunities).values({ rfp_name: `More ${i}`, issuer_name: "Issuer", lifecycle_state: "drafting", submission_deadline: at(25) }).returning().get();
      db.insert(S.requirements).values({ rfp_id: more.rfp_id, ordinal: 0, requirement_text: "q", normalized_requirement: "q", category: "security", source_label: "1" }).run();
    }
    expect(settled()).toBe(before);
  });
});
