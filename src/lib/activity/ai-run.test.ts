import { describe, expect, it } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { editResponse, sendBack } from "@/lib/review/states";
import { aiRunRows, runDetail, runOutcome } from "./ai-run";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "R", issuer_name: "I", lifecycle_state: "drafting" }).returning().get();
  const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, source_label: "4.01", category: "security", requirement_text: "q", normalized_requirement: "q" }).returning().get();
  const base = { rfp_id: rfp.rfp_id, task_version: "1", provider: "openai" as const, model_id: "m", prompt_hash: "h", schema_version: "1", latency_ms: 1200, generated_at: "2026-09-24T12:00:00.000Z" };
  const draft = db.insert(S.ai_runs).values({ ...base, correlation_id: `draft-${q.requirement_id}-1`, task_id: "AI-TASK-009", kind: "generate", tier: "reasoning", status: "ok", cost_usd: 0.02 }).returning().get();
  const answer = db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "TSI encrypts data.", ai_run_id: draft.ai_run_id, created_at: "2026-09-24T12:00:01.000Z" }).returning().get();
  const check = db.insert(S.ai_runs).values({ ...base, correlation_id: `autocheck-${answer.response_item_id}-2`, task_id: "JUDGE", kind: "judge", judge_adapter: "typesafe", status: "error", cost_usd: 0 }).returning().get();
  return { db, rfp, q, draft, check, answer };
}

describe("one AI run, read from Activity (AI plan phase 2)", () => {
  it("names what the run was about and what people did with it after", () => {
    const { db, q, draft, answer } = seed();
    const edited = editResponse(db, { response_item_id: answer.response_item_id, response_text: "TSI encrypts data at rest.", actor_id: "nikki.parker" });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    sendBack(db, { response_item_id: edited.response_item.response_item_id, actor_id: "nikki.parker", reason: "Needs a source." });

    const d = runDetail(db, draft);
    expect(d).toMatchObject({ name: "Drafting answers", tier: "Reasoning tier", ok: true, outcome: "Finished." });
    expect(d.on).toEqual([{ label: "Question 4.01", href: `/rfps/${draft.rfp_id}/drafting?requirement=${q.requirement_id}` }]);
    expect(d.after.map((a) => a.what)).toEqual(["Answer edited", "Answer sent back"]);
    expect(d.after[0].who).toBe("Nikki Parker");
    expect(d.events_href).toContain("correlation_id=");
  });

  it("finds the answer a check read from its correlation id, and says how it ended in plain words", () => {
    const { db, check } = seed();
    const d = runDetail(db, check);
    expect(d).toMatchObject({ tier: "Fact checker", ok: false, outcome: "The fact checker did not answer, so the work went on without this read." });
    expect(d.on.map((s) => s.label)).toEqual(["Question 4.01"]);
    expect(runOutcome({ kind: "generate", status: "refused_ceiling" }).text).toBe("Not run: the AI spend limit was reached.");
  });

  it("lists each kind of work's runs newest first", () => {
    const { db, draft, check } = seed();
    const rows = aiRunRows(db, [draft, check]);
    expect(rows.get("AI-TASK-009")).toMatchObject({ total: 1, rows: [{ ai_run_id: draft.ai_run_id, on: "Question 4.01", ok: true }] });
    expect(rows.get("JUDGE")?.rows[0]).toMatchObject({ ok: false, on: "Question 4.01" });
  });
});
