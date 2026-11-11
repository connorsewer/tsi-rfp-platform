import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { signOffRefusal, startFinalQa } from "@/lib/export/final-qa";
import { finalQaStatus } from "@/lib/rfp/final-qa-status";
import { submissionChecklist } from "@/lib/export/submission";
import { rfpOverview } from "@/lib/rfp/overview";
import { rfpActs } from "@/lib/today/acts";
import { blocksSubmission } from "@/lib/export/submission";
import { refusalFor, stopsStep, workChecks } from "./open-work";

/**
 * D-481 step 1, the proof. Ready to send is worked out in 7 places and the next step comes from 6
 * (plan https://claude.ai/artifact/NQ2nwB8oewgPCA3KKtZa6r). This file records, on main ad355442, where
 * they disagree, and maps every check Send and Final QA refuse on to the open-work kind that will
 * carry it. Steps 2 and 3 turn the "today" expectations below into "every reader says the same".
 */

const NIKKI = "nikki.parker";
const NOW = new Date("2026-11-20T00:00:00.000Z");

/** D-151: every portal check confirmed, so only the checks under test stand in the way. */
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

/**
 * Send's rows that stay beside open work (plan, "Appendix"). They never stop the send. Every other
 * row Send shows is an open-work check, so a new row cannot skip open work.
 */
const ADVISORY = ["no_blanks", "form_pointers", "deadline_confirmed", "branded_proposal", "rfp_asks", "package_files", "authorization", "receipt", "client_logo", "letter_signed"];

function seed() {
  const db = openDb(":memory:");
  const rfp = db
    .insert(S.rfp_opportunities)
    .values({ rfp_name: "Proof", issuer_name: "Buyer", lifecycle_state: "final_qa", opportunity_owner_id: NIKKI, submission_deadline: "2026-12-01T20:00:00.000Z" })
    .returning()
    .get();
  db.insert(S.portal_checklists).values({ rfp_id: rfp.rfp_id, ...ALL_CHECKS }).run();
  const req = (v: Partial<typeof S.requirements.$inferInsert> & { source_label: string; ordinal: number }) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, requirement_text: "r", normalized_requirement: v.source_label, category: "general", mandatory_level: "mandatory", ...v }).returning().get();
  const q = req({ source_label: "1.01", ordinal: 1 });
  // A mandatory instruction nobody has shown an answer place for: the D-030 refusal at sign-off.
  req({ source_label: "2.01", ordinal: 2, kind: "instruction" });
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Yes.", status: "approved", owner_approved_by: NIKKI }).run();
  return { db, rfp_id: rfp.rfp_id };
}

describe("D-481 step 1: where ready to send and the next step disagree today", () => {
  it("D-030: Today and the Overview offer the sign-off that the server refuses", () => {
    const { db, rfp_id } = seed();

    // The server: sign-off is refused for the open mandatory row.
    expect(finalQaStatus(db, rfp_id).state).toBe("in_qa");
    expect(signOffRefusal(db, rfp_id)).toBe("The list of mandatory requirements has 1 open row (2.01). Close it, then sign off.");

    // Today: the one act is "Sign off final QA", with nothing about the row that stops it.
    const today = rfpActs(db, NIKKI, rfp_id, NOW).map((a) => a.kind);
    expect(today).toEqual(["sign_off_final_qa"]);

    // The Overview's "Next up" reads the same acts, so it offers the same refused step.
    const next = rfpOverview(db, rfp_id, { now: NOW })!.next.items.map((i) => i.title);
    expect(next).toEqual(["Sign off final QA"]);

    // Send counts the row as blocking, with 5 other blocking checks no page above names.
    const blocking = submissionChecklist(db, rfp_id, NOW)
      .filter((i) => i.blocking && !i.ok)
      .map((i) => i.key);
    expect(blocking).toEqual(["answers_checked", "final_qa", "required_artifacts", "compliance_matrix", "pricing_form", "signed_forms"]);
  });

  it("the pricing and signed forms stop the send even when the buyer asked for neither", () => {
    // Today these two block on every RFP until a package item is marked as such. The plan's
    // "only when the buyer sent them" is a new rule: it ships with its own decision, not D-481.
    const { db, rfp_id } = seed();
    const rows = submissionChecklist(db, rfp_id, NOW);
    expect(db.select().from(S.package_items).all()).toEqual([]);
    expect(rows.filter((i) => i.key === "pricing_form" || i.key === "signed_forms").map((i) => [i.key, i.ok, i.blocking])).toEqual([
      ["pricing_form", false, true],
      ["signed_forms", false, true],
    ]);
  });

  it("every check Send can show is an open-work check or an advisory row", () => {
    const SRC = join(__dirname, "..");
    const keysIn = (f: string) => [...readFileSync(join(SRC, f), "utf8").matchAll(/key: "([a-z_]+)"/g)].map((m) => m[1]);
    const advisoryKeys = new Set(["export/submission.ts", "export/reminders.ts"].flatMap(keysIn));
    expect([...advisoryKeys].sort()).toEqual([...ADVISORY].sort());

    // Only open work's checks block: Send writes `blocking: true` once, for the rows it takes from open work.
    const send = readFileSync(join(SRC, "export", "submission.ts"), "utf8");
    const written = [...send.matchAll(/(?:^\s*|[{,] )blocking: ([^,\n}]+)/gm)].map((m) => m[1].trim()).filter((v) => v !== "boolean;");
    expect(written.filter((v) => v !== "false")).toEqual(["true"]);

    // No open-work check shares a key with an advisory row.
    const workKeys = keysIn("rfp/open-work.ts");
    expect(workKeys.filter((k) => advisoryKeys.has(k))).toEqual([]);
  });

});

describe("D-481 step 2: Send and Final QA read open work, and nothing they refuse changes", () => {
  const fixtures = {
    "final QA with a mandatory row open": () => seed(),
    "drafting with no questions and the buyer's matrix on": () => {
      const db = openDb(":memory:");
      const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Empty", issuer_name: "Buyer", lifecycle_state: "drafting", matrix_on: true }).returning().get().rfp_id;
      return { db, rfp_id };
    },
    "final QA with the mandatory row answered": () => {
      const s = seed();
      s.db.update(S.requirements).set({ mandatory_level: "informational" }).where(eq(S.requirements.source_label, "2.01")).run();
      return s;
    },
  };

  for (const [name, make] of Object.entries(fixtures)) {
    it(`${name}: Send blocks on exactly the open checks that stop the send`, () => {
      const { db, rfp_id } = make();
      const blocking = submissionChecklist(db, rfp_id, NOW).filter(blocksSubmission).map((i) => i.key);
      const stopping = workChecks(db, rfp_id, { now: NOW }).filter((c) => stopsStep(c, "send")).map((c) => c.key);
      expect(blocking).toEqual(stopping);
      expect(refusalFor(db, rfp_id, "send", NOW) === null).toBe(stopping.length === 0);
    });
  }

  it("the buyer's matrix row is an open-work check when the response carries the matrix", () => {
    const { db, rfp_id } = fixtures["drafting with no questions and the buyer's matrix on"]();
    expect(workChecks(db, rfp_id, { now: NOW }).map((c) => c.key)).toContain("printed_matrix");
    expect(submissionChecklist(db, rfp_id, NOW).find((i) => i.key === "printed_matrix")?.blocking).toBe(true);
  });

  it("Final QA's start keeps its words: the RFP's state first, then the first open check", () => {
    const { db, rfp_id } = fixtures["drafting with no questions and the buyer's matrix on"]();
    expect(startFinalQa(db, { rfp_id, started_by: NIKKI })).toEqual({ ok: false, error: "No questions have been extracted yet, so there is nothing to check. Final QA starts when every question is done." });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "decision_pending" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(startFinalQa(db, { rfp_id, started_by: NIKKI })).toMatchObject({ ok: false, error: expect.stringMatching(/^This RFP is .*Final QA starts once drafting has\. Final QA starts when every question is done\.$/) });
  });

  it("the sign-off and Final QA's start refuse with the first open check that stops them", () => {
    const { db, rfp_id } = seed();
    expect(signOffRefusal(db, rfp_id)).toBe(refusalFor(db, rfp_id, "sign_off"));
    expect(workChecks(db, rfp_id, { stop: "sign_off" }).map((c) => c.key)).toEqual(["questions_approved", "review_checks", "compliance_matrix"]);
    expect(workChecks(db, rfp_id, { stop: "final_qa_start" }).map((c) => c.key)).toEqual(["questions_approved", "draft_checks"]);
  });
});
