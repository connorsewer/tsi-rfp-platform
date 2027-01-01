import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { openActs } from "@/lib/today/acts";
import { buyerQa } from "./buyer-questions";
import { dropSuggestion, keepSuggestion, inBuyersWords, withoutLead, openSuggestions, startBuyerSuggestions, suggestBuyerQuestions, suggestionsState } from "./buyer-suggestions";
import { teamViewer } from "@/lib/today/viewer";

const NOW = new Date("2026-10-01T12:00:00Z");

function seed(questions_deadline = "2026-10-06T21:00:00Z") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI 26-26", issuer_name: "Saskatchewan Government Insurance", questions_deadline }).returning().get();
  const [q1, q2] = [
    ["2.03", "Describe your call answering service levels for inbound calls."],
    ["4.01", "Accounts will be placed monthly in the format described in Appendix C."],
  ].map(([label, text], i) => db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, category: "operations", requirement_text: text, normalized_requirement: text }).returning().get());
  db.insert(S.extracted_fields).values({ rfp_id: rfp.rfp_id, field_name: "annual_volume", extracted_value: "12,000 or 18,000", confidence: 0.4, status: "conflicting" }).run();
  db.insert(S.requirement_gates).values({ rfp_id: rfp.rfp_id, requirement_id: q2.requirement_id, gate_category: "data", system_classification: "unresolved", system_rationale: "Appendix C is referenced but not in the package.", confidence: 0.3 }).run();
  return { db, rfp, q1, q2 };
}

const gateway = (seen: { input?: unknown } = {}) =>
  ({
    generate: async (_task: unknown, input: unknown) => {
      seen.input = input;
      return {
        ai_run_id: "r",
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.03, latency_ms: 1 },
        output: {
          status: "ok",
          failure: null,
          result: {
            suggestions: [
              { question: "Please provide Appendix C, referenced in 4.01, or confirm the placement file format.", about: "4.01", why: "We can't confirm we can load the files without it.", basis: "missing_information" },
              { question: "Please confirm the expected annual placement volume.", about: null, why: "The RFP gives two volumes, and pricing depends on it.", basis: "conflicting_terms" },
            ],
          },
        },
      };
    },
  }) as unknown as AiGateway;

describe("suggested questions for the buyer (D-120)", () => {
  it("reads the requirements, the open fields and gates, and what was already asked", async () => {
    const { db, rfp, q2 } = seed();
    db.insert(S.buyer_questions).values({ rfp_id: rfp.rfp_id, question_text: "When is the award expected?", asked_by: "nikki.parker" }).run();
    const seen: { input?: Record<string, unknown> } = {};
    const s = await suggestBuyerQuestions(db, gateway(seen), rfp.rfp_id, "c");
    expect(seen.input).toMatchObject({
      buyer: "Saskatchewan Government Insurance",
      open_fields: [{ field: "annual_volume", status: "conflicting" }],
      open_gates: [{ about: "4.01", category: "data" }],
      already_asked: ["When is the award expected?"],
    });
    expect(s.map((x) => [x.label, x.requirement_id])).toEqual([["4.01", q2.requirement_id], [null, null]]);
    expect(openSuggestions(db, rfp.rfp_id)).toHaveLength(2);
  });

  it("adds a suggestion as a draft to send, in the person's words, and drops another; neither shows again", async () => {
    const { db, rfp, q2 } = seed();
    const [a, b] = await suggestBuyerQuestions(db, gateway(), rfp.rfp_id, "c");
    expect(keepSuggestion(db, { rfp_id: rfp.rfp_id, key: a.key, text: "Please share Appendix C.", actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(dropSuggestion(db, { rfp_id: rfp.rfp_id, key: b.key, actor_id: "nikki.parker" })).toMatchObject({ ok: true });
    expect(openSuggestions(db, rfp.rfp_id)).toEqual([]);
    const qa = buyerQa(db, rfp.rfp_id);
    expect(qa.drafts.map((d) => [d.question_text, d.requirement_id, d.asked_by])).toEqual([["Please share Appendix C.", q2.requirement_id, "nikki.parker"]]);
    expect(keepSuggestion(db, { rfp_id: rfp.rfp_id, key: a.key, actor_id: "nikki.parker" }).ok).toBe(false);
  });

  it("shows on Today while the buyer takes questions, and stops once the deadline passes", async () => {
    const { db, rfp } = seed();
    await suggestBuyerQuestions(db, gateway(), rfp.rfp_id, "c");
    const act = openActs(db, teamViewer(), NOW).find((x) => x.kind === "send_buyer_questions");
    expect(act?.title).toBe("Review 2 suggested questions for the buyer");
    const late = new Date("2026-10-07T12:00:00Z");
    expect(openActs(db, teamViewer(), late).find((x) => x.kind === "send_buyer_questions")).toBeUndefined();
    expect(suggestionsState(db, rfp.rfp_id, late)).toMatchObject({ open: [], can_suggest: false });
  });

  it("keeps a written question on Today after the deadline, without a date, so it no longer ranks first as late", () => {
    const { db, rfp } = seed();
    db.insert(S.buyer_questions).values({ rfp_id: rfp.rfp_id, question_text: "Is a bid bond required?", asked_by: "nikki.parker" }).run();
    const before = openActs(db, teamViewer(), NOW).find((x) => x.kind === "send_buyer_questions");
    expect(before).toMatchObject({ title: "Send 1 question to the buyer", dueAt: "2026-10-06T21:00:00Z" });
    const late = openActs(db, teamViewer(), new Date("2026-10-17T12:00:00Z")).find((x) => x.kind === "send_buyer_questions");
    expect(late).toMatchObject({ title: "Send or drop 1 question for the buyer", dueAt: null, group: "anytime", objectLabel: "SGI 26-26 · questions deadline passed Oct 6" });
  });

  it("drops a lead-in naming the question, since the label already leads", () => {
    expect(withoutLead("Regarding requirement 1.03, could SGI provide Schedule A?")).toBe("Could SGI provide Schedule A?");
    expect(withoutLead("Regarding requirements 1.08 and 3.19.6, does the Canada-only rule apply to backups?")).toBe("Regarding requirements 1.08 and 3.19.6, does the Canada-only rule apply to backups?");
  });

  it("puts a row's own words where the model wrote the name Signet gave it, since the buyer reads the question (D-660)", async () => {
    const { db, rfp, q1, q2 } = seed();
    for (const q of [q1, q2]) db.update(S.requirements).set({ source_label: null }).where(eq(S.requirements.requirement_id, q.requirement_id)).run();
    const said = (question: string) => ({ question, about: "#1", why: "w", basis: "missing_information" });
    const model = { generate: async () => ({ ai_run_id: "r", output: { status: "ok", failure: null, result: { suggestions: [said("Regarding requirement #1, does #2 apply to calls?"), said("Regarding #1, what is due?")] } } }) } as unknown as AiGateway;
    const [a, b] = await suggestBuyerQuestions(db, model, rfp.rfp_id, "c");
    expect(a).toMatchObject({ requirement_id: q1.requirement_id, question: "Does “Accounts will be placed monthly in the format described in…” apply to calls?" });
    expect(b.question).toBe("What is due?");
  });

  it("keeps the buyer's own #N in a suggested question, and replaces only a name Signet gave (D-660)", () => {
    const own = new Map([["#1", "“First”"], ["#2", "“Second”"], ["#14", "“Fourteenth”"]]);
    const words = (q: string, rfp = "") => inBuyersWords(q, own, [rfp]);
    for (const q of ["Does Addendum #1 replace Attachment #2, or both?", "Do Addenda #1 and #2 both apply?", "Is TSI's #1 call centre in scope?", "Is form #9 needed?", "Does Task Order #1 end in Option Year #2?", "Does Amendment No. #1 apply?"]) expect(words(q)).toBe(q);
    expect(words("Is Building #2 in scope?", "Work happens in Building\n#2.")).toBe("Is Building #2 in scope?");
    expect(words("Is Building #2 in scope?", "Work happens in Building #21.")).toBe("Is Building “Second” in scope?");
    expect(words("Does requirement #14 apply to #1, or to requirements #1 and #2?")).toBe("Does requirement “Fourteenth” apply to “First”, or to requirements “First” and “Second”?");
    expect(words("Does item #14 apply?")).toBe("Does item “Fourteenth” apply?");
    expect(words("Does item #2 apply?", "Price Item #2 by the hour.")).toBe("Does item #2 apply?");
  });

  it("takes the buyer's own #N from the RFP, across a line break, and not from what Signet wrote (D-660)", async () => {
    const { db, rfp, q1, q2 } = seed();
    db.update(S.requirements).set({ source_label: null, requirement_text: "Staff work in Building\n#2." }).where(eq(S.requirements.requirement_id, q1.requirement_id)).run();
    db.update(S.requirements).set({ source_label: null }).where(eq(S.requirements.requirement_id, q2.requirement_id)).run();
    db.insert(S.buyer_questions).values({ rfp_id: rfp.rfp_id, question_text: "Does requirement #2 apply to calls?", asked_by: "writer.one" }).run();
    const model = { generate: async () => ({ ai_run_id: "r", output: { status: "ok", failure: null, result: { suggestions: [{ question: "Is Building #2 open when requirement #2 starts?", about: null, why: "w", basis: "missing_information" }] } } }) } as unknown as AiGateway;
    const [s] = await suggestBuyerQuestions(db, model, rfp.rfp_id, "c");
    expect(s.question).toBe("Is Building #2 open when requirement “Accounts will be placed monthly in the format described in…” starts?");
  });

  it("isn't started after the deadline, and the chain's start runs only the first time", async () => {
    const past = seed("2026-01-01T00:00:00Z");
    expect(startBuyerSuggestions(past.db, gateway(), past.rfp.rfp_id)).toMatchObject({ ok: false, message: "The questions deadline has passed." });
    const { db, rfp } = seed("2099-01-01T00:00:00Z");
    await suggestBuyerQuestions(db, gateway(), rfp.rfp_id, "c");
    expect(startBuyerSuggestions(db, gateway(), rfp.rfp_id, { onlyFirst: true })).toMatchObject({ ok: false, message: "Questions were already suggested." });
  });
});
