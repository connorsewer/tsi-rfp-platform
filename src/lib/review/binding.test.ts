import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { ai_runs, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import type { AiGateway, JudgeResult } from "@/lib/ai-gateway/contracts";
import { checkCitations } from "@/lib/draft/citation-check";
import { answersInReview } from "@/lib/today/detail";
import { cleanAnswerIds } from "@/lib/write/clean-approve";
import { bindingCheck, bindingPromptHash, draftCheck, draftReadHash, storedBinding } from "./binding";
import { editResponse, writeResponse } from "./states";
import { recordEvent } from "@/lib/domain/events";

const FEE = "State your contingency fee.";
const HISTORY = "Provide a brief history of your company.";

function stub(probability: number): Pick<AiGateway, "judge"> {
  return {
    async judge(_state, questions): Promise<JudgeResult> {
      return {
        adapter: "typesafe",
        calibrated: true,
        answers: questions.map((q) => ({ kind: "noul" as const, id: q.id, probability })),
        usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 },
        ai_run_id: "stub",
      };
    },
  };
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

describe("commits-TSI read (D-044)", () => {
  it("reads one yes/no over the requirement and the draft", async () => {
    expect((await bindingCheck(stub(0.93), FEE, "14.5% of amounts collected.", { rfp_id: null, correlation_id: "c" }))?.probability).toBe(0.93);
    expect(await bindingCheck({ judge: async () => Promise.reject(new Error("down")) }, FEE, "x", { rfp_id: null, correlation_id: "c" })).toBeNull();
  });

  it("finds the stored read of these words only, never the version an edit came from", () => {
    const db = openDb(":memory:");
    logRead(db, FEE, "14.5% of amounts collected.", 0.93);
    const reads = storedBinding(db, [
      { key: "read", requirement: FEE, answer: "14.5% of amounts collected." },
      { key: "edited", requirement: FEE, answer: "14.5%, fixed for the term." },
      { key: "unread", requirement: HISTORY, answer: "Founded in 1981." },
    ]);
    expect(reads.get("read")).toBe(0.93);
    expect(reads.has("edited")).toBe(false);
    expect(reads.has("unread")).toBe(false);
  });

  it("an edited answer is unread on Today until its own read lands, and the check after an edit reads the new words", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review" }).returning().get();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: FEE, normalized_requirement: FEE.toLowerCase(), category: "pricing", source_label: "Q1" }).returning().get();
    const first = writeResponse(db, { rfp_id: rfp.rfp_id, requirement_id: req.requirement_id, response_text: "14.5% of amounts collected.", actor_id: "nikki.parker" });
    if (!first.ok) throw new Error(first.error);
    logRead(db, FEE, "14.5% of amounts collected.", 0.93);
    expect(answersInReview(db, rfp.rfp_id)[0].binding).toBe(true);

    const edited = editResponse(db, { response_item_id: first.response_item.response_item_id, response_text: "12% of amounts collected, fixed for the term.", actor_id: "nikki.parker" });
    if (!edited.ok) throw new Error(edited.error);
    const [item] = answersInReview(db, rfp.rfp_id);
    expect(item).toMatchObject({ version: 2, binding: false, checked: false });

    const states: Array<Record<string, unknown>> = [];
    const reads = stub(0.95);
    const gateway: Pick<AiGateway, "judge"> = { judge: (state, questions, opts) => (states.push(state), reads.judge(state, questions, opts)) };
    await checkCitations(db, gateway as AiGateway, edited.response_item.response_item_id, "c");
    expect(states).toContainEqual({ requirement: FEE, draft: "12% of amounts collected, fixed for the term." });
  });

  it("leaves an edited answer out of bulk approve until its own words are read", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review" }).returning().get();
    const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, requirement_text: HISTORY, normalized_requirement: HISTORY.toLowerCase(), category: "general", source_label: "Q1" }).returning().get();
    // A version the checks read clean: every sentence supported, confidence above every line.
    const version = (n: number, text: string) => {
      const row = db
        .insert(response_items)
        .values({
          rfp_id: rfp.rfp_id,
          requirement_id: req.requirement_id,
          version: n,
          response_text: text,
          status: "drafted",
          claims: [{ claim_text: text, source_ids: ["lib-1"], support_class: "direct_source" }],
          confidence_profile: { source_support: 1, requirement_coverage: 1, freshness: 1, promise_risk: 1, overall: 1 },
        })
        .returning()
        .get();
      recordEvent(db, { correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: row.response_item_id });
      return row;
    };
    const first = version(1, "Founded in 1981.");
    logRead(db, HISTORY, "Founded in 1981.", 0.06);
    expect(cleanAnswerIds(db, rfp.rfp_id)).toEqual([first.response_item_id]);
    // An edit that added a commitment: the old "doesn't commit TSI" read is not its own.
    version(2, "Founded in 1981. Fees fixed at 12% for the term.");
    expect(cleanAnswerIds(db, rfp.rfp_id)).toEqual([]);
    // D-423: a best guess's blank is never approved in bulk, even with its words read.
    const blank = "Founded in 1981. Offices: [To confirm: Where are the offices?]";
    const third = version(3, blank);
    logRead(db, HISTORY, blank, 0.06);
    expect(cleanAnswerIds(db, rfp.rfp_id)).toEqual([]);
    version(4, "Founded in 1981.");
    expect(cleanAnswerIds(db, rfp.rfp_id)).not.toContain(third.response_item_id);
  });


  it("puts the answers that commit TSI ahead of new text on Today, and new text ahead of the rest (AI plan 3.6)", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const add = (ordinal: number, text: string, answer: string, flagged = false, checked = true) => {
      const req = db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: text, normalized_requirement: text.toLowerCase(), category: "general", source_label: `Q${ordinal + 1}` }).returning().get();
      const row = db
        .insert(response_items)
        .values({
          rfp_id: rfp.rfp_id,
          requirement_id: req.requirement_id,
          response_text: answer,
          status: "drafted",
          governance_flags: flagged ? [{ kind: "citation_check", verdict: "amber", claim_text: "c", detail: "d" }] : [],
          required_domain_reviews: [],
          source_reference_ids: [],
        })
        .returning()
        .get();
      // Only a version Run checks has read can be clean (D-050).
      if (checked)
        recordEvent(db, { correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: row.response_item_id });
    };
    add(0, HISTORY, "Founded in 1981.");
    add(1, FEE, "14.5% of amounts collected.");
    add(2, "Confirm your insurance limits.", "$10 million in cyber cover.", true);
    add(3, "List your offices.", "Horsham and Norcross.", true);
    logRead(db, FEE, "14.5% of amounts collected.", 0.93);
    logRead(db, "Confirm your insurance limits.", "$10 million in cyber cover.", 0.9);
    logRead(db, HISTORY, "Founded in 1981.", 0.06);
    const order = answersInReview(db, rfp.rfp_id);
    expect(order.map((a) => a.label)).toEqual(["Q2", "Q3", "Q4", "Q1"]);
    expect(order.map((a) => a.binding)).toEqual([true, true, false, false]);
  });

  it("never counts an unchecked answer with no flags as clean (D-050)", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", line_of_business: "TSI_CANADA", lifecycle_state: "owner_review", submission_deadline: "2099-01-01T00:00:00.000Z" }).returning().get();
    const req = (ordinal: number) =>
      db.insert(requirements).values({ rfp_id: rfp.rfp_id, ordinal, requirement_text: `q${ordinal}`, normalized_requirement: `q${ordinal}`, category: "general", source_label: `Q${ordinal + 1}` }).returning().get();
    const edited = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req(0).requirement_id, response_text: "TSI is HIPAA certified.", status: "needs_domain_review", governance_flags: [], required_domain_reviews: [], source_reference_ids: [] }).returning().get();
    const checked = db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: req(1).requirement_id, response_text: "Founded in 1981.", status: "drafted", governance_flags: [], required_domain_reviews: [], source_reference_ids: [] }).returning().get();
    recordEvent(db, { correlation_id: "t", rfp_id: rfp.rfp_id, event_type: "response_item.governance_checked", actor_type: "system", actor_id: "governance.runGovernance", related_object_type: "response_item", related_object_id: checked.response_item_id });
    const order = answersInReview(db, rfp.rfp_id);
    // Nobody knows yet what an unchecked answer says, so it sits ahead of a checked clean one.
    expect(order.map((a) => [a.id, a.checked])).toEqual([
      [edited.response_item_id, false],
      [checked.response_item_id, true],
    ]);
  });
});

describe("coverage and commits-TSI in one request", () => {
  it("asks both questions at once and counts the request once", async () => {
    const asked: string[][] = [];
    const gateway: Pick<AiGateway, "judge"> = {
      async judge(state, questions, opts) {
        asked.push(questions.map((q) => q.id));
        expect(opts.feature).toBe("draft_read");
        return stub(0.8).judge(state, questions, opts);
      },
    };
    const read = await draftCheck(gateway, FEE, "14.5% of amounts collected.", { rfp_id: null, correlation_id: "c" });
    expect(asked).toEqual([["coverage", "binding", "review"]]);
    expect(read.coverage?.probability).toBe(0.8);
    expect(read.binding?.probability).toBe(0.8);
    expect(read.binding?.usage.input_tokens).toBe(0);
    expect(await draftCheck({ judge: async () => Promise.reject(new Error("down")) }, FEE, "x", { rfp_id: null, correlation_id: "c" })).toEqual({ coverage: null, binding: null });
  });

  it("finds a joint read in the log, and still finds a read made before it", () => {
    const db = openDb(":memory:");
    db.insert(ai_runs)
      .values({ correlation_id: "c", task_id: "JUDGE", task_version: "1.0.0", kind: "judge", provider: "openai", model_id: "jev", judge_adapter: "typesafe", prompt_hash: draftReadHash(FEE, "14.5%."), schema_version: "1", status: "ok", output: { answers: [{ kind: "noul", id: "coverage", probability: 0.9 }, { kind: "noul", id: "binding", probability: 0.91 }] } })
      .run();
    logRead(db, HISTORY, "Founded in 1964.", 0.1);
    const found = storedBinding(db, [
      { key: "fee", requirement: FEE, answer: "14.5%." },
      { key: "history", requirement: HISTORY, answer: "Founded in 1964." },
    ]);
    expect(found.get("fee")).toBe(0.91);
    expect(found.get("history")).toBe(0.1);
  });
});

