import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { confirmFieldsDetail } from "./detail";
import { openActs } from "./acts";
import { chainStatus } from "@/lib/chain/status";
import { rfpLanding } from "@/lib/rfp/landing";
import { teamViewer } from "@/lib/today/viewer";

const NIKKI = "nikki.parker";
const NOW = new Date("2026-10-20T15:00:00.000Z");
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000).toISOString();

function seed(dates: Partial<typeof S.rfp_opportunities.$inferInsert> = {}) {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "RIHCA coding", issuer_name: "RIHCA", rfp_lead_id: NIKKI, lifecycle_state: "drafting", submission_deadline: inDays(14), submission_timezone: "America/New_York", ...dates })
    .returning()
    .get();
  const acts = () => openActs(db, teamViewer(), NOW).filter((a) => a.rfpId === rfp.rfp_id);
  return { db, rfp, acts };
}

describe("key date reminders on Today (D-259)", () => {
  it("reminds of the questions deadline in its last days even with nothing written", () => {
    expect(seed({ questions_deadline: inDays(8) }).acts().find((a) => a.kind === "send_buyer_questions")).toBeUndefined();
    const soon = seed({ questions_deadline: inDays(3) }).acts().find((a) => a.kind === "send_buyer_questions");
    expect(soon?.title).toMatch(/^Questions to the buyer close /);
    expect(seed({ questions_deadline: inDays(-1) }).acts().find((a) => a.kind === "send_buyer_questions")).toBeUndefined();
  });

  it("reminds of a pre-bid meeting in the week before it, until it starts", () => {
    expect(seed({ pre_bid_datetime: inDays(9) }).acts().some((a) => a.kind === "pre_bid_meeting")).toBe(false);
    const act = seed({ pre_bid_datetime: inDays(1) }).acts().find((a) => a.kind === "pre_bid_meeting");
    expect(act).toMatchObject({ priority: "deadline_risk", dueAt: inDays(1) });
    expect(seed({ pre_bid_datetime: inDays(-0.1) }).acts().some((a) => a.kind === "pre_bid_meeting")).toBe(false);
  });

  it("dates the wait for the buyer's answers, and asks a person to look once the date passes", () => {
    const sent = (posted: string) => {
      const s = seed({ q_and_a_release_datetime: posted });
      s.db.insert(S.buyer_questions).values({ rfp_id: s.rfp.rfp_id, question_text: "Is a bid bond required?", asked_by: NIKKI, status: "sent", sent_by: NIKKI, sent_at: inDays(-3) }).run();
      return s.acts().find((a) => a.kind === "waiting_buyer")!;
    };
    expect(sent(inDays(2))).toMatchObject({ group: "waiting", dueAt: inDays(2), waitingOn: { status: expect.stringMatching(/^Answers due /) } });
    const late = sent(inDays(-1));
    expect(late.group).toBe("overdue");
    expect(late.title).toMatch(/^Check for the buyer's answers/);
  });

  it("asks for the buyer's posted answers when TSI asked nothing, until a file comes in", () => {
    const { db, rfp, acts } = seed({ q_and_a_release_datetime: inDays(-1) });
    expect(acts().find((a) => a.kind === "buyer_answers_posted")?.title).toBe("Look for the buyer's posted answers");
    db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "portal_download", original_filename: "Addendum 1.pdf", normalized_display_name: "Addendum 1.pdf", downloaded_or_captured_at: inDays(-0.5), captured_by: NIKKI, storage_reference: "a" }).run();
    expect(acts().some((a) => a.kind === "buyer_answers_posted")).toBe(false);
  });

  it("asks a person to confirm a reminder date the read found, offering the read's value", () => {
    const { db, rfp, acts } = seed();
    db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "pre_bid_datetime", extracted_value: "October 22, 2026 at 10 AM", normalized_value: "2026-10-22T10:00:00", confidence: 0.9, status: "found" }).run();
    // Not a reminder date: a found contract term stays settled.
    db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "contract_term", extracted_value: "3 years", normalized_value: "3 years", confidence: 0.9, status: "found" }).run();
    expect(acts().find((a) => a.kind === "confirm_fields")?.objectLabel).toContain("1 date found to confirm");
    expect(confirmFieldsDetail(db, rfp.rfp_id).open).toEqual([expect.objectContaining({ name: "pre_bid_datetime", status: "found", suggested: "2026-10-22T10:00:00" })]);
  });
  it("keeps a reminder off the RFP's Waiting on you line and its landing", async () => {
    const { db, rfp, acts } = seed({ pre_bid_datetime: inDays(1), lifecycle_state: "planning" });
    const all = acts();
    expect(all.some((a) => a.kind === "pre_bid_meeting")).toBe(true);
    expect(chainStatus(db, rfp.rfp_id, teamViewer(), NOW, all).waiting?.title).not.toBe("Pre-bid meeting");
    // The header line every RFP page shows (Fields, Submit, ...) reads chainStatus, which also reads the acts itself.
    expect(chainStatus(db, rfp.rfp_id, teamViewer(), NOW).waiting?.title).not.toBe("Pre-bid meeting");
    const landing = await rfpLanding(rfp.rfp_id, { state: "planning" } as never, "proposal_manager", () => all);
    expect(landing).not.toContain("/plan");
  });

  it("keeps the questions-close-soon reminder off Waiting on you, and shows its own date in the detail", () => {
    const { db, rfp, acts } = seed({ questions_deadline: inDays(2) });
    const soon = acts().find((a) => a.kind === "send_buyer_questions")!;
    expect(soon.reminder).toEqual({ what: "Questions due", at: inDays(2), zone: "America/New_York" });
    expect(chainStatus(db, rfp.rfp_id, teamViewer(), NOW).waiting?.title).not.toBe(soon.title);
  });

  it("counts the award date among the dates to confirm, as Plan does", () => {
    const { db, rfp, acts } = seed();
    db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "award_expected_datetime", extracted_value: "December 1, 2026", normalized_value: "2026-12-01T17:00:00", confidence: 0.9, status: "found" }).run();
    expect(acts().find((a) => a.kind === "confirm_fields")?.objectLabel).toContain("1 date found to confirm");
  });
});
