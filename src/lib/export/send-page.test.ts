import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { openWork, stopping } from "@/lib/rfp/open-work";
import { finalQaCards } from "./final-qa-start";
import { exportPrimary, exportTakes, sendPage } from "./send-page";
import { submissionChecklist } from "./submission";

afterEach(() => vi.unstubAllEnvs());

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T00:00:00.000Z");

/** An RFP with one approved answer, checked, its instructions read and nothing else confirmed; final QA not started. */
function seed(text = "Yes, TSI does this.", checks: Partial<typeof S.portal_checklists.$inferInsert> = {}) {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Send", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get().rfp_id;
  db.insert(S.portal_checklists).values({ rfp_id, portal_name: "Portal", submission_instructions_checked: true, attested_by: NIKKI, attested_at: "2026-11-01T15:00:00.000Z", ...checks }).run();
  const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.01", normalized_requirement: "1.01", category: "general", source_label: "1.01", ordinal: 1, mandatory_level: "requested" }).returning().get();
  const answer = db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: text, status: "approved", owner_approved_by: NIKKI, owner_approved_at: "2026-11-10T15:00:00.000Z" }).returning().get();
  recordEvent(db, { correlation_id: "t", rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "test", related_object_type: "response_item", related_object_id: answer.response_item_id });
  db.insert(S.required_artifacts).values({ rfp_id, name: "Certificate of insurance", provided: true }).run();
  return { db, rfp_id };
}

describe("S5a: the Send page's stops", () => {
  it("lists exactly what stops the send, in open work's words, each with its own place", () => {
    vi.stubEnv("SEND_CHECKS", "at_approval");
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = seed("TSI keeps records for [To confirm: how many years] years.");
    const page = sendPage(db, rfp_id, NOW);
    // One stop per line: per person for the kinds a person holds, so every check that stops the send is there.
    expect([...new Set(page.stops.map((s) => s.key.split(":")[0]))]).toEqual(stopping(openWork(db, rfp_id, NOW), "send").map((i) => i.check));
    expect(page.stops.find((s) => s.key === "no_guess_blanks:nobody")).toMatchObject({ problem: "1 answer has a blank marked To confirm." });
    expect(page.stops.find((s) => s.key === "no_guess_blanks:nobody")?.place).toEqual({ href: `/rfps/${rfp_id}/drafting?filter=all&q=To+confirm`, words: "Fill it" });
    expect(page.stops.every((s) => s.place !== null)).toBe(true);
    expect(page).toMatchObject({ authorized: false, received: false });
  });

  it("names final QA's next act: the press while the switch is off, Mark final QA done while it starts by itself", () => {
    vi.stubEnv("SEND_CHECKS", "at_approval");
    vi.stubEnv("FINAL_QA_START", "press");
    const off = seed();
    expect(sendPage(off.db, off.rfp_id, NOW).stops.find((s) => s.key === "final_qa")?.place?.words).toBe("Start final QA");
    vi.stubEnv("FINAL_QA_START", "itself");
    expect(sendPage(off.db, off.rfp_id, NOW).stops.find((s) => s.key === "final_qa")?.place).toEqual({ href: `/rfps/${off.rfp_id}/review/final-qa`, words: "Mark final QA done" });
  });

  it("Final QA shows the checks that stop the send: an unread addendum alone while the send reads the checks at approval", () => {
    vi.stubEnv("FINAL_QA_START", "itself");
    vi.stubEnv("SEND_CHECKS", "at_approval");
    const { db, rfp_id } = seed();
    const on = finalQaCards(db, rfp_id, "in_qa");
    expect(on.draft).toBeNull();
    expect(on.review?.checks.map((c) => c.key)).toEqual(["addenda_checked"]);
    expect(on.review?.note).toMatch(/^Usually checked before sending\./);
    vi.stubEnv("SEND_CHECKS", "all");
    const all = finalQaCards(db, rfp_id, "in_qa");
    expect(all.draft?.note).toMatch(/^Usually checked before sending\./);
    expect(all.review?.checks.length).toBeGreaterThan(1);
    vi.stubEnv("FINAL_QA_START", "press");
    expect(finalQaCards(db, rfp_id, "in_qa")).toMatchObject({ draft: null });
    expect(finalQaCards(db, rfp_id, "in_qa").review?.note).toMatch(/^Usually checked before signing off final QA\./);
  });
});

describe("S-34: the Send list says each fact once, and the Checklist keeps each row whole", () => {
  /** The seed, with a second question that is drafted and not approved. */
  function withOpenQuestion() {
    const { db, rfp_id } = seed();
    const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.02", normalized_requirement: "1.02", category: "general", source_label: "1.02", ordinal: 2, mandatory_level: "requested" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: "Draft.", status: "drafted" }).run();
    return { db, rfp_id };
  }

  it("leaves the not-done count off the Final QA stop, which the questions stop already says", () => {
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = withOpenQuestion();
    const stops = sendPage(db, rfp_id, NOW).stops;
    // D-481 step 3: the questions are said on their own line (one per writer), never again on Final QA's.
    expect(stops.some((s) => s.key.startsWith("questions_approved"))).toBe(true);
    expect(stops.find((s) => s.key === "final_qa")?.problem).toBe("Final QA is not signed off.");
    // The Checklist row stays whole, so Ask can quote it on its own.
    expect(submissionChecklist(db, rfp_id, NOW).find((i) => i.key === "final_qa")?.detail).toBe("Final QA is not started. 1 of 2 questions is not done yet.");
  });

  it("keeps a lifecycle reason: an RFP past final QA without a sign-off says so, with a question not done", () => {
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = withOpenQuestion();
    db.update(S.rfp_opportunities).set({ lifecycle_state: "submission_ready" }).run();
    const stop = sendPage(db, rfp_id, NOW).stops.find((s) => s.key === "final_qa");
    expect(stop?.problem).toContain("went past final QA without a sign-off");
    // D-545: a sign-off can still go on the record, so the stop links to it.
    expect(stop?.place).toEqual({ href: `/rfps/${rfp_id}/review/final-qa`, words: expect.any(String) });
    // A done RFP takes no sign-off, so its line does not offer one.
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect(sendPage(db, rfp_id, NOW).stops.find((s) => s.key === "final_qa")?.problem ?? "").not.toContain("went past");
  });
});

describe("D-636 (E-48): Export's one ink button is the next step", () => {
  it("is the download until a file is exported, then Authorize, then It went out, and none after the receipt", () => {
    const s = (exported: boolean, authorized: boolean, received: boolean) => exportPrimary({ exported, authorized, received });
    expect(s(false, false, false)).toBe("download");
    expect(s(true, false, false)).toBe("authorize");
    expect(s(true, true, false)).toBe("went_out");
    expect(s(false, true, false)).toBe("went_out");
    expect(s(true, true, true)).toBeNull();
    expect(exportPrimary(null)).toBeNull();
  });
  it("D-650 (X-59): once the receipt is the next step, It went out leads, whatever else is done", () => {
    expect(exportPrimary({ exported: false, authorized: false, received: false, receiptNext: true })).toBe("went_out");
    expect(exportPrimary({ exported: true, authorized: false, received: false, receiptNext: true })).toBe("went_out");
    expect(exportPrimary({ exported: true, authorized: true, received: true, receiptNext: true })).toBeNull();
  });
  it("D-650 (X-59): the send says the receipt is next once the due day has passed", () => {
    const { db, rfp_id } = seed();
    expect(sendPage(db, rfp_id, NOW).receiptNext).toBe(false);
    expect(sendPage(db, rfp_id, new Date("2026-12-02T00:00:00.000Z")).receiptNext).toBe(true);
  });
  it("D-657 (S-60): takes the next step only when its ink button opens that act", () => {
    const { db, rfp_id } = seed();
    const past = new Date("2026-12-02T00:00:00.000Z");
    expect(exportTakes(db, rfp_id, `confirm_sent:${rfp_id}`, past)).toBe(true);
    expect(exportTakes(db, rfp_id, `authorize_submission:${rfp_id}`, past)).toBe(false);
    expect(exportTakes(db, rfp_id, `review_answers:${rfp_id}`, past)).toBe(false);
    // Before the due day the ink button is the download, so the chip still leads to the act.
    expect(exportTakes(db, rfp_id, `confirm_sent:${rfp_id}`, NOW)).toBe(false);
    expect(exportTakes(db, rfp_id, `authorize_submission:${rfp_id}`, NOW)).toBe(false);
  });
  it("D-657 (S-60): the chip stays a link while the CRM says TSI passed, because It went out says the opposite", () => {
    const authorized = (status: string) => {
      const { db, rfp_id } = seed();
      db.insert(S.submission_authorizations).values({ rfp_id, package_version: "1", package_checksum: "c", submission_method: "portal", authorized_by: "Pat Doe" }).run();
      db.insert(S.zoho_rfp_records).values({ zoho_record_id: "z1", rfp_id, status }).run();
      return (now: Date) => exportTakes(db, rfp_id, `confirm_sent:${rfp_id}`, now);
    };
    expect(authorized("Pass")(NOW)).toBe(false);
    expect(authorized("Submitted")(NOW)).toBe(true);
    // Past the deadline the act asks "Did this go out?", whatever the CRM says.
    expect(authorized("Pass")(new Date("2026-12-02T00:00:00.000Z"))).toBe(true);
  });
});
