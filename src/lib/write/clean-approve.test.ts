import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { reviewFor } from "./added-words";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, requirements, response_items, rfp_opportunities, type GovernanceFlag } from "@/lib/domain/schema";
import { recordEvent } from "@/lib/domain/events";
import { bindingPromptHash } from "@/lib/review/binding";
import { answerMarks } from "./answer-marks";
import { outlineSections } from "./sections";
import { approveCleanAnswers, cleanAnswerIds, cleanInSection, cleanNote } from "./clean-approve";

/**
 * D-530 (Signet Lite B4): clean leaves out only what can hurt TSI in a batch. Each case is one answer with one thing
 * about it, at the default and with `policy.drafting.clean_strict` on (the rule before D-530).
 */

type Flag = GovernanceFlag;
const FULL = { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 };

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review" }).returning().get();
  let ordinal = 0;
  const row = (text: string, kind: "question" | "heading" = "question") =>
    db
      .insert(requirements)
      .values({ rfp_id: rfp.rfp_id, ordinal: ordinal++, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", kind, heading_level: kind === "heading" ? 1 : null, source_label: `Q${ordinal}` })
      .returning()
      .get();
  /** A checked answer whose commitment read is in, with the flags and scores given. */
  const answer = (question: string, text: string, o: { flags?: Flag[]; profile?: Partial<typeof FULL>; binding?: number; claims?: number } = {}) => {
    const req = row(question);
    const item = db
      .insert(response_items)
      .values({
        rfp_id: rfp.rfp_id,
        requirement_id: req.requirement_id,
        version: 1,
        response_text: text,
        status: "drafted",
        claims: Array.from({ length: o.claims ?? 1 }, () => ({ claim_text: text, source_ids: ["lib-1"], support_class: "direct_source" as const })),
        governance_flags: o.flags ?? [],
        confidence_profile: { ...FULL, ...o.profile },
      })
      .returning()
      .get();
    recordEvent(db, { correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: item.response_item_id });
    logRead(db, question, text, o.binding ?? 0.05);
    return item.response_item_id;
  };
  return { db, rfp_id: rfp.rfp_id, row, answer };
}

function logRead(db: Db, requirement: string, answer: string, probability: number) {
  db.insert(ai_runs)
    .values({
      correlation_id: "c",
      task_id: "JUDGE",
      task_version: "1.0.0",
      kind: "judge",
      provider: "openai",
      model_id: "jev",
      judge_adapter: "typesafe",
      prompt_hash: bindingPromptHash(requirement, answer),
      schema_version: "1",
      status: "ok",
      output: { answers: [{ kind: "noul", id: "binding", probability }] },
    })
    .run();
}

const amber = (kind: Flag["kind"]): Flag => ({ kind, verdict: "amber", claim_text: "TSI has served utilities since 1998.", detail: "" });

describe("words a person added through Ask (D-540)", () => {
  const ADDED = "TSI will return aged accounts at no cost.";
  const added = (db: Db, rfp_id: string, id: string, words: string) => {
    const item = db.select().from(response_items).all().find((r) => r.response_item_id === id)!;
    recordEvent(db, { correlation_id: "t", rfp_id, event_type: "response_item.edited", actor_type: "user", actor_id: "nikki.parker", related_object_type: "response_item", related_object_id: id, metadata: { requirement_id: item.requirement_id, version: item.version, added_words: { by: "Nikki Parker", words, heading: null } } });
  };

  it("keeps out an answer that still holds them, even when the checks only flag their source", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("Describe returns.", `TSI has served utilities since 1998. ${ADDED}`, { flags: [{ ...amber("citation_check"), claim_text: ADDED }] });
    expect(cleanAnswerIds(db, rfp_id)).toEqual([id]);
    added(db, rfp_id, id, ADDED);
    expect(cleanAnswerIds(db, rfp_id)).toEqual([]);
  });

  it("never holds back a version written under D-421: its review line only marks the words on the page", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("Describe returns.", `TSI has served utilities since 1998. ${ADDED}`);
    db.update(response_items).set({ required_domain_reviews: [reviewFor("Nikki Parker", ADDED)] }).where(eq(response_items.response_item_id, id)).run();
    expect(cleanAnswerIds(db, rfp_id)).toEqual([id]);
  });

  it("lets it in again once a person has rewritten the words as their own", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("Describe returns.", "TSI has served utilities since 1998. TSI returns aged accounts free of charge.");
    added(db, rfp_id, id, ADDED);
    expect(cleanAnswerIds(db, rfp_id)).toEqual([id]);
  });
});

describe("clean answers (D-530)", () => {
  const cases: Array<{ name: string; flags?: Flag[]; profile?: Partial<typeof FULL>; binding?: number; text?: string; clean: boolean; strict: boolean }> = [
    { name: "nothing wrong", clean: true, strict: true },
    { name: "a partly supported citation", flags: [amber("citation_check")], clean: true, strict: false },
    { name: "an unreviewed or stale source", flags: [amber("trust_status")], clean: true, strict: false },
    { name: "low source support", profile: { source_support: 0.1 }, clean: true, strict: false },
    { name: "low freshness", profile: { freshness: 0.1 }, clean: true, strict: false },
    { name: "a figure not in the registry", flags: [amber("number_check")], clean: false, strict: false },
    { name: "an unsettled promise", flags: [amber("promise_expansion")], clean: false, strict: false },
    { name: "a restricted source", flags: [{ kind: "restricted_source", verdict: "amber", claim_text: "x", detail: "" }], clean: false, strict: false },
    { name: "low coverage (it does not answer the whole question)", profile: { requirement_coverage: 0.1 }, clean: false, strict: false },
    { name: "low promise risk", profile: { promise_risk: 0.1 }, clean: false, strict: false },
    { name: "a contradicted claim", flags: [{ kind: "citation_check", verdict: "red", claim_text: "x", detail: "" }], clean: false, strict: false },
    { name: "a blank left from a best guess", text: "Offices: [To confirm: Where are the offices?]", clean: false, strict: false },
  ];
  for (const c of cases)
    it(`${c.clean ? "lets in" : "keeps out"} ${c.name}${c.strict === c.clean ? "" : ", and clean_strict keeps it out"}`, () => {
      const { db, rfp_id, answer } = setup();
      const id = answer("Provide a brief history of your company.", c.text ?? "TSI has served utilities since 1998.", c);
      expect(cleanAnswerIds(db, rfp_id).includes(id)).toBe(c.clean);
      expect(cleanAnswerIds(db, rfp_id, true).includes(id)).toBe(c.strict);
    });

  it("keeps out an answer that commits TSI, even when its only other flag is a partly supported citation", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("What is your delivery time?", "TSI will deliver within 5 days.", { flags: [amber("citation_check")], binding: 0.95 });
    expect(cleanAnswerIds(db, rfp_id)).not.toContain(id);
  });

  it("keeps out an answer that cites nothing", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("Provide a brief history of your company.", "TSI has served utilities since 1998.", { claims: 0 });
    expect(cleanAnswerIds(db, rfp_id)).not.toContain(id);
  });

  it("D-595 (review M1): keeps out an answer whose every sentence the drafter wrote as application, with no source", () => {
    const { db, rfp_id, answer } = setup();
    const id = answer("How will you support our patients?", "TSI will support every patient the client refers.", { flags: [amber("citation_check")] });
    db.update(response_items).set({ claims: [{ claim_text: "TSI will support every patient the client refers.", source_ids: [], support_class: "application" }] }).where(eq(response_items.response_item_id, id)).run();
    expect(cleanAnswerIds(db, rfp_id)).not.toContain(id);
    // One cited sentence beside the application lets it in.
    db.update(response_items).set({ claims: [{ claim_text: "TSI will support every patient the client refers.", source_ids: [], support_class: "application" }, { claim_text: "TSI answers calls.", source_ids: ["lib-1"], support_class: "direct_source" }] }).where(eq(response_items.response_item_id, id)).run();
    expect(cleanAnswerIds(db, rfp_id)).toContain(id);
  });

  it("notes the claims not yet matched to a source on each answer it approves", () => {
    expect(cleanNote(0)).toBe("Approved with the clean answers: no blocked or contradicted claim, no blank, nothing that commits TSI.");
    expect(cleanNote(2)).toMatch(/ 2 claims are not yet matched to a source\.$/);
    const { db, rfp_id, answer } = setup();
    const id = answer("Provide a brief history of your company.", "TSI has served utilities since 1998.", { flags: [amber("citation_check")] });
    expect(approveCleanAnswers(db, rfp_id, "nikki.parker", [id])).toEqual({ approved: 1, skipped: 0 });
    expect(db.select().from(response_items).all().find((r) => r.response_item_id === id)?.status).toBe("approved");
  });

  it("approves one section's clean answers only, and the re-check at write time holds the section", () => {
    const { db, rfp_id, row, answer } = setup();
    const one = row("Company background", "heading");
    const a = answer("Provide a brief history of your company.", "TSI has served utilities since 1998.");
    const two = row("Technology", "heading");
    const b = answer("Describe your platform.", "TSI runs its platform in two data centers.");
    const c = answer("Describe your uptime.", "TSI meets 99.9% uptime.", { flags: [amber("number_check")] });
    expect(cleanInSection(db, rfp_id, one.requirement_id)).toEqual([a]);
    expect(cleanInSection(db, rfp_id, two.requirement_id)).toEqual([b]);
    expect(c).toBeTruthy();
    // Design: the header's count is the rows under it marked Clean, and the press approves exactly those.
    const { marks } = answerMarks(db, rfp_id);
    for (const s of outlineSections(db, rfp_id))
      expect(s.question_ids.filter((q) => marks.get(q) === "clean")).toHaveLength(cleanInSection(db, rfp_id, s.section_id).length);
    // An id from another section is skipped, not approved.
    expect(approveCleanAnswers(db, rfp_id, "nikki.parker", [a, b], one.requirement_id)).toEqual({ approved: 1, skipped: 1 });
    expect(cleanAnswerIds(db, rfp_id)).toEqual([b]);
  });
});
