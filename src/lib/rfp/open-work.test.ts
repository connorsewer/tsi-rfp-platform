import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { finalQaStatus, signOffRefusal, startFinalQa } from "@/lib/export/final-qa";
import { blocksSubmission, submissionChecklist } from "@/lib/export/submission";
import { openWork, stopping } from "./open-work";

/**
 * D-481 step 2, the pin. One RFP where nothing stops the send, then one case per open-work kind with
 * exactly that kind open. For each case: the checklist rows that stop the send, with their words, and
 * the words Final QA's start and sign-off refuse with. These were recorded on main before open work
 * existed, so a refactor that changes any rule or any word fails here.
 */

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T00:00:00.000Z");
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

type Open = "none" | "questions" | "unchecked" | "to_confirm" | "gate" | "artifact" | "pricing" | "signed" | "mandatory" | "portal" | "final_qa";

function seed(open: Open, state: "drafting" | "final_qa" = "final_qa", signedOff = true) {
  const db: Db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Pin", issuer_name: "Buyer", lifecycle_state: state, opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" })
    .returning()
    .get();
  const rfp_id = rfp.rfp_id;
  db.insert(S.portal_checklists).values(open === "portal" ? { rfp_id, portal_name: "Testing portal" } : { rfp_id, ...ALL_CHECKS }).run();
  const answer = (label: string, ordinal: number, text: string, status: "approved" | "needs_domain_review" = "approved", checked = true) => {
    const req = db
      .insert(S.requirements)
      .values({ rfp_id, requirement_text: `Question ${label}`, normalized_requirement: label, category: "general", source_label: label, ordinal, mandatory_level: "requested" })
      .returning()
      .get();
    const item = db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: text, status, owner_approved_by: status === "approved" ? NIKKI : null }).returning().get();
    if (checked) recordEvent(db, { correlation_id: "pin", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: item.response_item_id });
    return req;
  };
  answer("1.01", 1, "Yes, TSI does this.");
  if (open === "questions") answer("1.02", 2, "Draft words.", "needs_domain_review");
  if (open === "unchecked") answer("1.03", 3, "Approved, never checked.", "approved", false);
  if (open === "to_confirm") answer("1.04", 4, "TSI keeps records for [To confirm: how many years] years.");
  if (open === "gate") {
    const g = answer("1.05", 5, "We meet it.");
    db.insert(S.requirement_gates).values({ requirement_id: g.requirement_id, rfp_id, gate_category: "insurance", system_classification: "pass_candidate", system_rationale: "pin", confidence: 0.9 }).run();
  }
  if (open === "mandatory") {
    db.insert(S.requirements).values({ rfp_id, requirement_text: "Submit three copies.", normalized_requirement: "2.01", category: "general", source_label: "2.01", ordinal: 6, mandatory_level: "mandatory", kind: "instruction" }).run();
  }
  const pkg = (document_type: string, name: string) =>
    db.insert(S.package_items).values({ rfp_id, source_type: "portal_download", original_filename: name, normalized_display_name: name, document_type, captured_by: "test", storage_reference: "unused" }).run();
  if (open !== "pricing") pkg("pricing_form", "Pricing.xlsx");
  if (open !== "signed") pkg("submission_form", "Form 3 Signature Page.pdf");
  db.insert(S.required_artifacts).values({ rfp_id, name: "Certificate of insurance", provided: open !== "artifact" }).run();
  if (state === "final_qa") recordEvent(db, { correlation_id: "pin", rfp_id, event_type: "final_qa.started", actor_type: "user", actor_id: NIKKI, related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  if (state === "final_qa" && open !== "final_qa" && signedOff) {
    recordEvent(db, { correlation_id: "pin", rfp_id, event_type: "final_qa.signed_off", actor_type: "user", actor_id: NIKKI, reason: "Read it.", related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  }
  return { db, rfp_id };
}

const stops = (db: Db, rfp_id: string) =>
  submissionChecklist(db, rfp_id, NOW)
    .filter(blocksSubmission)
    .map((i) => `${i.key}: ${i.detail}`);

describe("D-481 step 2: open work changes no stop and no word (recorded on main 9a8b495e)", () => {
  it("nothing stops the send on the clear RFP", () => {
    const { db, rfp_id } = seed("none");
    expect(stops(db, rfp_id)).toEqual([]);
    expect(finalQaStatus(db, rfp_id).state).toBe("signed_off");
  });

  it.each<[Open, string[]]>([
    ["questions", ["questions_approved: 1 question is not done yet. 1 written answer is not approved yet."]],
    ["unchecked", ["answers_checked: Approved without the checks reading that version: 1.03. Open each one and run the checks."]],
    ["to_confirm", ["no_guess_blanks: Fill or remove these blanks before the bid goes out: 1.04 (1 blank)."]],
    ["gate", ["open_gates: 1 requirement that can make TSI not eligible is still undecided: 1.05. Confirm TSI meets each one, or say why not."]],
    ["artifact", ["required_artifacts: Still missing: Certificate of insurance."]],
    ["pricing", ["pricing_form: No package item is marked as a pricing form."]],
    ["signed", ["signed_forms: No package item is marked as a submission form."]],
    ["mandatory", ["compliance_matrix: 1 mandatory requirement still open: 2.01."]],
    ["final_qa", ["final_qa: Final QA started by nikki.parker. It needs a sign-off."]],
  ])("with only %s open, the send stops on exactly that row, in today's words", (open, expected) => {
    const { db, rfp_id } = seed(open);
    expect(stops(db, rfp_id)).toEqual(expected);
  });

  it("with the Submit checks open, the send stops on them and on the Final QA sign-off they block", () => {
    const { db, rfp_id } = seed("portal");
    expect(stops(db, rfp_id).map((s) => s.split(":")[0])).toEqual(["submit_checks"]);
  });

  it("Final QA's start and sign-off refuse in today's words", () => {
    const draft = seed("questions", "drafting");
    expect(startFinalQa(draft.db, { rfp_id: draft.rfp_id, started_by: NIKKI })).toEqual({ ok: false, error: "1 of 2 questions is not done yet. Final QA starts when every question is done." });

    const portal = seed("portal", "drafting");
    const started = startFinalQa(portal.db, { rfp_id: portal.rfp_id, started_by: NIKKI });
    expect(started.ok).toBe(false);
    expect(!started.ok && started.error).toMatch(/^Confirm the Draft checks/);

    const mandatory = seed("mandatory", "final_qa", false);
    expect(signOffRefusal(mandatory.db, mandatory.rfp_id)).toBe("The list of mandatory requirements has 1 open row (2.01). Close it, then sign off.");
  });

  it.each<Open>(["none", "questions", "unchecked", "to_confirm", "gate", "artifact", "pricing", "signed", "mandatory", "portal", "final_qa"])(
    "with %s open, Send's blocking rows are exactly the open items that stop the send, and Final QA's start refuses exactly when one stops it",
    (open) => {
      const start = seed(open, "drafting");
      const startStops = stopping(openWork(start.db, start.rfp_id, NOW), "final_qa_start").length > 0;
      expect(startFinalQa(start.db, { rfp_id: start.rfp_id, started_by: NIKKI }).ok).toBe(!startStops);
      const { db, rfp_id } = seed(open);
      const rows = submissionChecklist(db, rfp_id, NOW).filter(blocksSubmission).map((i) => i.key);
      expect(rows).toEqual(stopping(openWork(db, rfp_id, NOW), "send").map((i) => i.check));
    },
  );

  it.each<Open>(["none", "questions", "mandatory", "unchecked", "portal"])("with %s open, the sign-off refuses exactly when an open item stops it", (open) => {
    const { db, rfp_id } = seed(open, "final_qa", false);
    expect(signOffRefusal(db, rfp_id) !== null).toBe(stopping(openWork(db, rfp_id, NOW), "sign_off").length > 0);
  });
});
