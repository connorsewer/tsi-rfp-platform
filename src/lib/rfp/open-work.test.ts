import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { finalQaStatus, signOffFinalQa, signOffRefusal, startFinalQa } from "@/lib/export/final-qa";
import { confirmNoArtifacts, sendRowsOpen, submissionChecklist } from "@/lib/export/submission";
import { switchMatrix } from "@/lib/export/matrix";
import { attachLibraryDocument } from "@/lib/library/artifacts";
import { attachKeyPersonnel } from "@/lib/library/key-personnel";
import { openWork, stopping } from "./open-work";

/** A row's own flags: it can stop the send and is not met. Open work must say the same (D-481 step 5: sendRowsOpen). */
const flagged = (i: { blocking: boolean; ok: boolean }) => i.blocking && !i.ok;

// D-481 recorded these as main had them, before D-528: the old way (FINAL_QA_START=press).
// The old way pinned: final QA by the press, and Send listing every check (D-528, D-529 off).
beforeEach(() => {
  vi.stubEnv("FINAL_QA_START", "press");
  vi.stubEnv("SEND_CHECKS", "all");
});
afterEach(() => vi.unstubAllEnvs());

/**
 * D-481 step 2, the pin. One RFP where nothing stops the send, then one case per open-work kind with
 * exactly that kind open. For each case: the checklist rows that stop the send, with their words, and
 * what Final QA's start and sign-off record as open (D-545: they never refuse on it). The rows were
 * recorded on main before open work existed, so a refactor that changes any rule or any word fails here.
 */

const NIKKI = "nikki.parker";
/** The checks a final QA event recorded as open (D-545). */
const recorded = (db: Db, type: string) =>
  ((db.select().from(S.workflow_events).all().filter((e) => e.event_type === type).at(-1)?.metadata as { open?: { check: string }[] } | undefined)?.open ?? []).map((o) => o.check);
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

type Open =
  | "none"
  | "questions"
  | "unchecked"
  | "to_confirm"
  | "leftovers"
  | "gate"
  | "artifact"
  | "expired"
  | "replaced"
  | "stale_team"
  | "none_unconfirmed"
  | "none_confirmed"
  | "due_later"
  | "pricing"
  | "signed"
  | "mandatory"
  | "printed"
  | "draft_checks"
  | "portal"
  | "final_qa";

/** A library document, as the library holds one. */
const libraryDoc = (db: Db, title: string, meta: Record<string, unknown>, trust_status = "imported_unreviewed") =>
  db
    .insert(S.content_items)
    .values({ title, content_type: "attachment", content_text_or_reference: title, content_hash: title, trust_status: trust_status as never, origin: "document_library", metadata: { entity: "TSI", superseded_by: null, ...meta } })
    .returning()
    .get();

function seed(open: Open, state: "drafting" | "final_qa" = "final_qa", signedOff = true) {
  const db: Db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Pin", issuer_name: "Buyer", lifecycle_state: state, opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" })
    .returning()
    .get();
  const rfp_id = rfp.rfp_id;
  db.insert(S.portal_checklists)
    .values(open === "portal" ? { rfp_id, portal_name: "Testing portal" } : open === "draft_checks" ? { rfp_id, ...ALL_CHECKS, questionnaire_sections_checked: false, upload_sections_checked: false } : { rfp_id, ...ALL_CHECKS })
    .run();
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
  if (open === "leftovers") answer("1.06", 7, "TSI serves [ClientName] from its Toronto office.");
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
  // S-01: with no forms extracted, a person says none are required, or the send waits for them to.
  if (open === "none_confirmed") confirmNoArtifacts(db, { rfp_id, actor_id: NIKKI, note: "The RFP asks for no forms." });
  if (open !== "none_unconfirmed" && open !== "none_confirmed") {
    const coi = db.insert(S.required_artifacts).values({ rfp_id, name: "Certificate of insurance", provided: open !== "artifact" && open !== "expired" && open !== "replaced" }).returning().get();
    // D-021: a library file attached while current, which has since expired or been replaced.
    if (open === "expired" || open === "replaced") {
      const file = libraryDoc(db, "COI - TSI - exp 2026-11-15", { doc_type: "insurance_certificate", valid_through: "2026-11-15" });
      const r = attachLibraryDocument(db, { rfp_id, required_artifact_id: coi.required_artifact_id, content_item_id: file.content_item_id, actor_id: NIKKI }, new Date("2026-11-01T15:00:00Z"));
      if (!r.ok) throw new Error(r.message);
      if (open === "replaced") {
        db.update(S.content_items).set({ trust_status: "superseded", metadata: { entity: "TSI", superseded_by: null, doc_type: "insurance_certificate", valid_through: "2027-11-15" } }).where(eq(S.content_items.content_item_id, file.content_item_id)).run();
        libraryDoc(db, "COI - TSI - exp 2027-11-15", { doc_type: "insurance_certificate", valid_through: "2027-11-15" });
      }
    }
  }
  // D-024: a resume chosen while its person was on the team, who has left since.
  if (open === "stale_team") {
    const lee = db.insert(S.people).values({ name: "Lee Gone" }).returning().get();
    db.insert(S.domain_owners).values({ person_id: lee.person_id, domain: "pricing", role_type: "primary" }).run();
    const resumes = db.insert(S.required_artifacts).values({ rfp_id, name: "Resumes of key personnel" }).returning().get();
    const cv = libraryDoc(db, "Lee Gone - Resume - TSI - 2026", { doc_type: "resume", doc_type_label: "Resume", person: "Lee Gone", year: 2026 });
    const r = attachKeyPersonnel(db, { rfp_id, required_artifact_id: resumes.required_artifact_id, content_item_ids: [cv.content_item_id], actor_id: NIKKI }, new Date("2026-11-01T15:00:00Z"));
    if (!r.ok) throw new Error(r.message);
    db.update(S.domain_owners).set({ effective_to: "2026-11-10T00:00:00Z" }).where(eq(S.domain_owners.person_id, lee.person_id)).run();
  }
  // D-150: a form due only on award is named, and never stops the send.
  if (open === "due_later") db.insert(S.required_artifacts).values({ rfp_id, name: "Performance bond", timing: "on_award", provided: false }).run();
  // D-298: the buyer's matrix printed in the response, with its rows not yet marked Comply.
  if (open === "printed") {
    const r = switchMatrix(db, { person_id: NIKKI, actor_id: NIKKI, role: "super_admin", via: "button", correlation_id: "pin" }, { rfp_id, on: true });
    if (!r.ok) throw new Error(r.message);
  }
  if (state === "final_qa") recordEvent(db, { correlation_id: "pin", rfp_id, event_type: "final_qa.started", actor_type: "user", actor_id: NIKKI, related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  if (state === "final_qa" && open !== "final_qa" && signedOff) {
    recordEvent(db, { correlation_id: "pin", rfp_id, event_type: "final_qa.signed_off", actor_type: "user", actor_id: NIKKI, reason: "Read it.", related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  }
  return { db, rfp_id };
}

const stops = (db: Db, rfp_id: string) =>
  submissionChecklist(db, rfp_id, NOW)
    .filter(flagged)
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
    ["to_confirm", ["no_guess_blanks: Blanks still to fill or remove: 1.04 (1 blank)."]],
    ["gate", ["open_gates: 1 requirement that can make TSI not eligible is still undecided: 1.05. Confirm TSI meets each one, or say why not."]],
    ["artifact", ["required_artifacts: Still missing: Certificate of insurance."]],
    ["expired", ["required_artifacts: Attached file out of date: COI - TSI - exp 2026-11-15 (expired 2026-11-15)."]],
    ["replaced", ["required_artifacts: Attached file out of date: COI - TSI - exp 2026-11-15 (replaced by a newer version)."]],
    ["stale_team", ["required_artifacts: Choose the team again: Lee Gone has left."]],
    ["none_unconfirmed", ["required_artifacts: When Signet read the RFP, it found no forms or exhibits. It may have missed them. Check the solicitation and confirm none are required."]],
    ["pricing", ["pricing_form: No package item is marked as a pricing form."]],
    ["signed", ["signed_forms: No package item is marked as a submission form."]],
    ["mandatory", ["compliance_matrix: 1 mandatory requirement still open: 2.01."]],
    ["printed", ["printed_matrix: 1 row has no Comply. Notes go in the matrix only once approved."]],
    ["final_qa", ["final_qa: Final QA started by nikki.parker. It needs a sign-off."]],
  ])("with only %s open, the send stops on exactly that row, in today's words", (open, expected) => {
    const { db, rfp_id } = seed(open);
    expect(stops(db, rfp_id)).toEqual(expected);
  });

  it.each<[Open, string, string]>([
    ["none_confirmed", "required_artifacts", "Nikki Parker checked the solicitation: none are required. The RFP asks for no forms."],
    ["due_later", "required_artifacts", "All 1 due with the bid are provided. Not needed with the bid: Performance bond (on award)."],
    ["leftovers", "no_blanks", "Fill before it goes out: 1.06."],
  ])("with %s, nothing stops the send, and the %s row says so in today's words", (open, key, detail) => {
    const { db, rfp_id } = seed(open);
    expect(stops(db, rfp_id)).toEqual([]);
    expect(submissionChecklist(db, rfp_id, NOW).find((i) => i.key === key)?.detail).toBe(detail);
  });

  it("with only the Draft checks open, nothing stops the send, and Final QA's start records them", () => {
    const { db, rfp_id } = seed("draft_checks");
    expect(stops(db, rfp_id)).toEqual([]);
    const draft = seed("draft_checks", "drafting");
    expect(startFinalQa(draft.db, { rfp_id: draft.rfp_id, started_by: NIKKI }).ok).toBe(true);
    expect(recorded(draft.db, "final_qa.started")).toEqual(["draft_checks"]);
  });

  it("with the Submit checks open, the send stops on them and on the Final QA sign-off they block", () => {
    const { db, rfp_id } = seed("portal");
    expect(stops(db, rfp_id).map((s) => s.split(":")[0])).toEqual(["submit_checks"]);
  });

  it.each<Open>(["none", "questions", "unchecked", "to_confirm", "leftovers", "gate", "artifact", "expired", "replaced", "stale_team", "none_unconfirmed", "none_confirmed", "due_later", "pricing", "signed", "mandatory", "printed", "draft_checks", "portal", "final_qa"])(
    "with %s open, Send's blocking rows are exactly the open items before the send, and Final QA's start records exactly its own",
    (open) => {
      const start = seed(open, "drafting");
      const before = stopping(openWork(start.db, start.rfp_id, NOW), "final_qa_start").map((i) => i.check);
      expect(startFinalQa(start.db, { rfp_id: start.rfp_id, started_by: NIKKI }).ok).toBe(true);
      expect(recorded(start.db, "final_qa.started")).toEqual(before);
      const { db, rfp_id } = seed(open);
      const rows = submissionChecklist(db, rfp_id, NOW).filter(flagged).map((i) => i.key);
      expect(rows).toEqual(stopping(openWork(db, rfp_id, NOW), "send").map((i) => i.check));
      // The pages, the Authorize form and the authorization read the same rows, in the same order.
      expect(sendRowsOpen(db, rfp_id, submissionChecklist(db, rfp_id, NOW), NOW).map((i) => i.key)).toEqual(rows);
    },
  );

  it.each<Open>(["none", "questions", "mandatory", "printed", "unchecked", "draft_checks", "portal"])("with %s open, the sign-off goes through and records exactly the open items before it", (open) => {
    const { db, rfp_id } = seed(open, "final_qa", false);
    const before = stopping(openWork(db, rfp_id, NOW), "sign_off").map((i) => i.check);
    expect(signOffRefusal(db, rfp_id)).toBeNull();
    expect(signOffFinalQa(db, { rfp_id, signed_off_by: NIKKI, note: "" }).ok).toBe(true);
    expect(recorded(db, "final_qa.signed_off")).toEqual(before);
  });
});
