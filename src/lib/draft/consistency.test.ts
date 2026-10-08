import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AiGateway, AiRunResult, AiTask } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { writeResponse } from "@/lib/review/states";
import { applyReplacements, consistencyPlan, proposeConsistency } from "./consistency";

const SRC = "11111111-1111-4111-8111-111111111111";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Consistency", issuer_name: "WR Berkley", entity: "DEBTNEXT", lifecycle_state: "drafting" }).returning().get();
  const answer = (label: string, ordinal: number, text: string, status?: "approved") => {
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, source_label: label, category: "general", kind: "question", requirement_text: `Question ${label}`, normalized_requirement: `Question ${label}` }).returning().get();
    const r = writeResponse(db, { rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: text, actor_id: "nikki.parker" });
    if (status && r.ok) db.update(S.response_items).set({ status }).where(eq(S.response_items.response_item_id, r.response_item.response_item_id)).run();
    return q;
  };
  const a = answer("1.1", 0, `Reports go out weekly [${SRC}]. TSI Canada runs the portal.`);
  const b = answer("1.2", 1, "Reports go out monthly.");
  const c = answer("1.3", 2, "Reports go out weekly.", "approved");
  return { db, rfp_id: rfp.rfp_id, a, b, c };
}

function gatewayWith(edits: unknown[]): AiGateway & { inputs: unknown[] } {
  const inputs: unknown[] = [];
  return {
    inputs,
    async generate<TInput, TOutput>(task: AiTask<TInput, TOutput>, input: TInput): Promise<AiRunResult<TOutput>> {
      inputs.push(input);
      return { ai_run_id: "run", output: { status: "ok", failure: null, result: { edits } } as TOutput, provenance: { task_id: task.id } } as unknown as AiRunResult<TOutput>;
    },
  } as unknown as AiGateway & { inputs: unknown[] };
}

describe("consistency pass (D-178)", () => {
  it("applies an edit only where its words are there exactly once", () => {
    expect(applyReplacements("weekly and weekly", [{ find: "weekly", replace: "monthly" }])).toBeNull();
    expect(applyReplacements("Reports go out monthly.", [{ find: "monthly", replace: "weekly" }])).toBe("Reports go out weekly.");
    expect(applyReplacements("Reports.", [{ find: "missing", replace: "x" }])).toBeNull();
  });

  it("proposes redlines for drafted answers, keeps citations, and never edits an approved one", async () => {
    const { db, rfp_id, a, b, c } = seed();
    expect(consistencyPlan(db, rfp_id)).toMatchObject({ editable: 2, running: false });
    const gw = gatewayWith([
      { label: "1.2", kind: "conflict", reason: "Matches 1.1 and 1.3: weekly.", replacements: [{ find: "monthly", replace: "weekly" }] },
      { label: "1.1", kind: "other_company", reason: "DebtNext is bidding.", replacements: [{ find: "TSI Canada runs", replace: "DebtNext runs" }] },
      { label: "1.3", kind: "terms", reason: "Approved; must be skipped.", replacements: [{ find: "weekly", replace: "daily" }] },
      { label: "9.9", kind: "terms", reason: "Made up.", replacements: [{ find: "x", replace: "y" }] },
    ]);
    const n = await proposeConsistency(db, gw, { rfp_id, actor_id: "nikki.parker", batch_id: "consistency-1" });
    expect(n).toBe(2);
    // The model sees short citation marks and the approved answer as settled.
    const sent = (gw.inputs[0] as { answers: Array<{ source_object_type: string; text: string }> }).answers;
    expect(sent[0].text).toBe("Reports go out weekly [S1]. TSI Canada runs the portal.");
    expect(sent[2].source_object_type).toBe("approved_answer");
    const rows = db.select().from(S.proposed_changes).all();
    const byTarget = new Map(rows.map((r) => [r.target_id, r]));
    expect(byTarget.get(b.requirement_id)).toMatchObject({ source: "consistency", proposed_text: "Reports go out weekly.", reason: "Matches 1.1 and 1.3: weekly." });
    expect(byTarget.get(a.requirement_id)?.proposed_text).toBe(`Reports go out weekly [${SRC}]. DebtNext runs the portal.`);
    expect(byTarget.has(c.requirement_id)).toBe(false);
    // Answers with a change waiting are left out of the next pass.
    expect(consistencyPlan(db, rfp_id).editable).toBe(0);
  });
});
