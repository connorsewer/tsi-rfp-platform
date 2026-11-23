import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { finalQaCards } from "@/lib/export/final-qa-start";
import { submissionPage } from "@/lib/export/submission-page";
import { lineSentence, lineSentences, readinessDetail, stillOpen, withLineNote } from "./open-work-cards";
import { rfpOpenWork } from "./open-work-lines";

afterEach(() => vi.unstubAllEnvs());

const NIKKI = "nikki.parker";

/** An RFP in drafting with one approved answer and no portal check confirmed. */
function seed() {
  const db: Db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Cards", issuer_name: "Buyer", lifecycle_state: "drafting", opportunity_owner_id: NIKKI, submission_method: ["portal"], submission_deadline: "2026-12-01T20:00:00.000Z" }).returning().get().rfp_id;
  db.insert(S.portal_checklists).values({ rfp_id, portal_name: "Portal" }).run();
  const req = db.insert(S.requirements).values({ rfp_id, requirement_text: "Question 1.01", normalized_requirement: "1.01", category: "general", source_label: "1.01", ordinal: 1, mandatory_level: "mandatory" }).returning().get();
  db.insert(S.response_items).values({ rfp_id, requirement_id: req.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI, owner_approved_at: "2026-11-10T15:00:00.000Z" }).run();
  return { db, rfp_id };
}

describe("D-481 step 3 (Design MUST 4): Checklist and Final QA say open work's own sentence", () => {
  it("every check open work holds before the send is a Readiness row, and the row reads open work's sentence for it", () => {
    vi.stubEnv("SEND_CHECKS", "all");
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = seed();
    const { lines } = rfpOpenWork(db, rfp_id);
    const page = submissionPage(db, rfp_id)!;
    expect(page.lineWords).toEqual(lineSentences(lines));
    expect(Object.keys(page.lineWords).length).toBeGreaterThan(0);
    // Readiness lists what is open before the send: a check there with no row would leave its sentence unsaid.
    for (const check of new Set(lines.filter((l) => l.stops.includes("send")).map((l) => l.check))) expect(page.checklist.map((i) => i.key), check).toContain(check);
    // No gate words in any sentence either page shows.
    for (const words of Object.values(page.lineWords)) expect(words).not.toMatch(/\b(blocking|not met|stops?)\b/i);
  });

  it("every count of what is still open says \"things\", the word Today uses", () => {
    expect(stillOpen(1)).toBe("1 thing is still open");
    expect(stillOpen(8)).toBe("8 things are still open");
  });

  it("the Draft and Submit check cards lead with open work's sentence, then their own note", () => {
    vi.stubEnv("SEND_CHECKS", "all");
    vi.stubEnv("FINAL_QA_START", "press");
    const { db, rfp_id } = seed();
    const { lines } = rfpOpenWork(db, rfp_id);
    const draft = finalQaCards(db, rfp_id, "not_ready").draft!;
    const said = lineSentence(lines, "draft_checks")!;
    expect(said).toMatch(/^\d+ Draft checks? to confirm\.$/);
    expect(withLineNote(draft, lines).note).toBe(`${said} ${draft.note}`);
    const submit = submissionPage(db, rfp_id)!.submitCard!;
    expect(submit.note.startsWith(lineSentence(lines, "submit_checks")!)).toBe(true);
  });

  it("says nothing extra while open work names none of the card's checks", () => {
    const { db, rfp_id } = seed();
    const draft = finalQaCards(db, rfp_id, "not_ready").draft;
    if (draft) expect(withLineNote(draft, []).note).toBe(draft.note);
    expect(lineSentence([], "draft_checks")).toBeNull();
  });

  it("a Readiness row leads with the sentence, never repeats it, and Final QA's row keeps its own words", () => {
    expect(readinessDetail("answers_checked", "The checks did not read 4.01.", "1 approved answer was not checked as written.")).toBe("1 approved answer was not checked as written. The checks did not read 4.01.");
    expect(readinessDetail("submit_checks", "Not read yet.", "The submission instructions are not read yet.")).toBe("The submission instructions are not read yet.");
    expect(readinessDetail("addenda_read", "Nobody has said X. Confirm it.", "Nobody has said X.")).toBe("Nobody has said X. Confirm it.");
    expect(readinessDetail("final_qa", "Final QA is not started.", "Final QA is not marked done.")).toBe("Final QA is not started.");
    expect(readinessDetail("open_gates", "Detail.", undefined)).toBe("Detail.");
  });
});
