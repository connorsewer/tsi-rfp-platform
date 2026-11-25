import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { openWork, stopping } from "@/lib/rfp/open-work";
import { authorizeSubmission, submissionChecklist } from "./submission";

/** A row's own flags: it can stop the send and is not met. Open work must say the same (D-481 step 5: sendRowsOpen). */
const flagged = (i: { blocking: boolean; ok: boolean }) => i.blocking && !i.ok;

// D-529 is pending Connor, so these tests turn it on; the last describe holds it off.
beforeEach(() => vi.stubEnv("SEND_CHECKS", "at_approval"));
afterEach(() => vi.unstubAllEnvs());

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
  attested_at: "2026-11-01T15:00:00.000Z",
};

/** An RFP in final QA, signed off, one approved and checked answer citing a Library entry, one form provided, no package items. */
function seed(checks: Partial<typeof ALL_CHECKS> = {}, text = "Yes, TSI does this.") {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Send", issuer_name: "Buyer", lifecycle_state: "final_qa", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get();
  const rfp_id = rfp.rfp_id;
  db.insert(S.portal_checklists).values({ rfp_id, ...ALL_CHECKS, ...checks }).run();
  const entry = db.insert(S.content_items).values({ title: "Data retention", content_type: "atomic_answer", content_text_or_reference: "Seven years.", content_hash: "h1", trust_status: "approved_trusted", origin: "manual" }).returning().get();
  const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.01", normalized_requirement: "1.01", category: "general", source_label: "1.01", ordinal: 1, mandatory_level: "requested" }).returning().get();
  const answer = db
    .insert(S.response_items)
    .values({ rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: NIKKI, owner_approved_at: "2026-11-10T15:00:00.000Z", created_at: "2026-11-10T14:00:00.000Z", source_content_item_ids: [entry.content_item_id] })
    .returning()
    .get();
  recordEvent(db, { correlation_id: "t", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: answer.response_item_id });
  db.insert(S.required_artifacts).values({ rfp_id, name: "Certificate of insurance", provided: true }).run();
  recordEvent(db, { correlation_id: "t", rfp_id, event_type: "final_qa.started", actor_type: "user", actor_id: NIKKI, related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  recordEvent(db, { correlation_id: "t", rfp_id, event_type: "final_qa.signed_off", actor_type: "user", actor_id: NIKKI, reason: "Read it.", related_object_type: "rfp_opportunity", related_object_id: rfp_id });
  return { db, rfp_id, entry, answer };
}

const stops = (db: Db, rfp_id: string) =>
  submissionChecklist(db, rfp_id, NOW)
    .filter(flagged)
    .map((i) => `${i.key}: ${i.label}: ${i.detail}`);
const sameAsOpenWork = (db: Db, rfp_id: string) =>
  expect(
    submissionChecklist(db, rfp_id, NOW)
      .filter(flagged)
      .map((i) => i.key),
  ).toEqual(stopping(openWork(db, rfp_id, NOW), "send").map((i) => i.check));

describe("D-529: the send reads the checks made at approval", () => {
  it("B13: with no pricing or signed form in the package, nothing stops the send and neither row shows", () => {
    const { db, rfp_id } = seed();
    expect(stops(db, rfp_id)).toEqual([]);
    expect(submissionChecklist(db, rfp_id, NOW).filter((i) => i.key === "pricing_form" || i.key === "signed_forms")).toEqual([]);
    sameAsOpenWork(db, rfp_id);
  });

  it("B11: the one Submit check is Submission instructions read, with who and when; the package check and the other portal checks stop nothing", () => {
    const open = seed({ submission_instructions_checked: false, package_complete: false, questionnaire_sections_checked: false, q_and_a_checked: false, character_limits_checked: false });
    expect(stops(open.db, open.rfp_id)).toEqual(["submit_checks: Submission instructions read: Not read yet."]);
    sameAsOpenWork(open.db, open.rfp_id);
    const read = seed({ package_complete: false });
    expect(stops(read.db, read.rfp_id)).toEqual([]);
    expect(submissionChecklist(read.db, read.rfp_id, NOW).find((i) => i.key === "submit_checks")).toMatchObject({ ok: true, label: "Submission instructions read", detail: "Read by Nikki Parker, Nov 1." });
  });

  it("B10 with B11: an unread addendum stops the send, in plain words", () => {
    const { db, rfp_id } = seed({ addenda_checked: false });
    expect(stops(db, rfp_id)).toEqual(["addenda_read: Buyer updates (addenda) read: Nobody has said the buyer updates (addenda) were read. Confirm it on Final QA."]);
    sameAsOpenWork(db, rfp_id);
  });

  it("B12: an approved answer whose Library text changed after approval stops the send, and its next approval clears it", () => {
    const { db, rfp_id, entry, answer } = seed();
    db.insert(S.content_item_versions).values({ content_item_id: entry.content_item_id, version: 2, title: "Data retention", body: "Ten years.", content_hash: "h2", actor_id: NIKKI, via: "app", created_at: "2026-11-12T15:00:00.000Z" }).run();
    expect(stops(db, rfp_id)).toEqual(["answers_checked: Every approved answer was checked as written: The Library text that 1.01 uses was changed or taken out after it was approved. Read 1.01 again."]);
    sameAsOpenWork(db, rfp_id);
    db.update(S.response_items).set({ owner_approved_at: "2026-11-13T15:00:00.000Z" }).where(eq(S.response_items.response_item_id, answer.response_item_id)).run();
    expect(stops(db, rfp_id)).toEqual([]);
  });

  it("B12: an approved answer whose Library entry was taken out after approval stops the send in the same words", () => {
    const { db, rfp_id, entry } = seed();
    db.update(S.content_items).set({ trust_status: "archived" }).where(eq(S.content_items.content_item_id, entry.content_item_id)).run();
    expect(stops(db, rfp_id)).toEqual(["answers_checked: Every approved answer was checked as written: The Library text that 1.01 uses was changed or taken out after it was approved. Read 1.01 again."]);
    sameAsOpenWork(db, rfp_id);
  });

  it("B12: an approved version the checks never read still stops the send, in plain words", () => {
    const { db, rfp_id } = seed();
    const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.02", normalized_requirement: "1.02", category: "general", source_label: "1.02", ordinal: 2, mandatory_level: "requested" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI }).run();
    expect(stops(db, rfp_id)).toEqual(["answers_checked: Every approved answer was checked as written: The checks did not read the approved words of 1.02. Read it again."]);
  });

  it("B14, D-545: an authorization over a [To confirm] blank names the blank on its record", () => {
    const { db, rfp_id } = seed({}, "TSI keeps records for [To confirm: how many years] years.");
    expect(authorizeSubmission(db, { rfp_id, authorized_by: NIKKI, submission_method: "portal", conditions: [], package_version: "1" }).ok).toBe(true);
    const e = db.select().from(S.workflow_events).all().filter((x) => x.event_type === "submission.authorized").at(-1)!;
    expect(e.metadata).toMatchObject({ blanks: ["1.01 (1 blank)"] });
  });
});

describe("D-529 off (SEND_CHECKS=all): the send stops as before", () => {
  it("the form rows and every Submit check stop the send, and a condition passes a blank", () => {
    vi.stubEnv("SEND_CHECKS", "all");
    const { db, rfp_id } = seed({ package_complete: false }, "TSI keeps records for [To confirm: how many years] years.");
    expect(stops(db, rfp_id).map((s) => s.split(":")[0])).toEqual(["no_guess_blanks", "submit_checks", "pricing_form", "signed_forms"]);
    expect(openWork(db, rfp_id, NOW).items.some((i) => i.check === "addenda_read")).toBe(false);
  });
});
