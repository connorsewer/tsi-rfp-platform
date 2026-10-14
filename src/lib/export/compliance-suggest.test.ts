import { describe, expect, it } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { complianceMatrix, confirmInstruction } from "./compliance-matrix";
import { placementState, suggestPlacements } from "./compliance-suggest";

function seed() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "SGI 26-26", issuer_name: "Saskatchewan Government Insurance" }).returning().get();
  const add = (label: string, text: string, kind: "question" | "instruction", i: number) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: label, kind, mandatory_level: "mandatory", category: "operations", requirement_text: text, normalized_requirement: text }).returning().get();
  const q = add("3.04", "Describe how call recordings are kept.", "question", 0);
  db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "All calls are recorded and kept for seven years in Canada.", status: "approved" }).run();
  const keep = add("1.10", "Call recordings must be retained for seven years.", "instruction", 1);
  const insure = add("1.11", "Proof of insurance must be included.", "instruction", 2);
  const font = add("1.12", "Responses must use 11-point Arial.", "instruction", 3);
  db.insert(S.required_artifacts).values({ rfp_id: rfp.rfp_id, name: "Certificate of insurance", provided: true, provided_by: "nikki.parker" }).run();
  return { db, rfp, keep, insure, font };
}

/** `meets` is Jev's read per place, by `where`; a place it doesn't name reads 0.9. */
const gateway = (placements: unknown[], seen: { input?: unknown; judged?: Array<Record<string, unknown>> } = {}, meets: Record<string, number | "throw"> = {}) =>
  ({
    generate: async (_task: unknown, input: unknown) => {
      seen.input = input;
      return { ai_run_id: "r", usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0.01, latency_ms: 1 }, output: { status: "ok", failure: null, result: { placements } } };
    },
    judge: async (state: Record<string, unknown>) => {
      (seen.judged ??= []).push(state);
      const p = meets[String(state.where)] ?? 0.9;
      if (p === "throw") throw new Error("judge down");
      return { adapter: "typesafe", calibrated: true, answers: [{ kind: "noul", id: "meets", probability: p }], usage: { input_tokens: 1, output_tokens: 1, cost_usd: 0, latency_ms: 1 }, ai_run_id: "j" };
    },
  }) as unknown as Pick<AiGateway, "generate" | "judge">;

describe("where each instruction is met, suggested (D-121)", () => {
  it("reads the open instructions against the approved answers and documents, and keeps real places only", async () => {
    const { db, rfp, keep, insure } = seed();
    const seen: { input?: { instructions: Array<{ source_object_id: string }>; answers: Array<{ source_object_id: string }>; documents: unknown[] } } = {};
    const p = await suggestPlacements(
      db,
      gateway(
        [
          { about: "1.10", where: "Answer 3.04", passage: "All calls are recorded and kept for seven years in Canada." },
          { about: "1.11", where: "Certificate of insurance", passage: null },
          { about: "1.12", where: null, passage: null },
          { about: "9.99", where: "Answer 3.04", passage: "x" },
          { about: "1.11", where: "Answer 7.01", passage: "made up" },
        ],
        seen,
      ),
      rfp.rfp_id,
      "nikki.parker",
      "c",
    );
    expect(seen.input!.instructions.map((i) => i.source_object_id)).toEqual(["1.10", "1.11", "1.12"]);
    expect(seen.input!.answers.map((a) => a.source_object_id)).toEqual(["Answer 3.04"]);
    expect(seen.input!.documents).toEqual([{ name: "Certificate of insurance", provided: true }]);
    expect(p.map((x) => [x.requirement_id, x.where])).toEqual([
      [keep.requirement_id, "Answer 3.04"],
      [insure.requirement_id, "Certificate of insurance"],
    ]);
  });

  it("shows a suggestion only while its row is open, and confirming stays a person's act", async () => {
    const { db, rfp, keep, insure } = seed();
    await suggestPlacements(db, gateway([{ about: "1.10", where: "Answer 3.04", passage: "kept for seven years" }, { about: "1.11", where: "Certificate of insurance", passage: null }]), rfp.rfp_id, "nikki.parker", "c");
    expect(complianceMatrix(db, rfp.rfp_id).blocking.map((r) => r.ref)).toEqual(["1.10", "1.11", "1.12"]);
    expect(Object.keys(placementState(db, rfp.rfp_id).suggested)).toEqual([keep.requirement_id, insure.requirement_id]);
    confirmInstruction(db, { rfp_id: rfp.rfp_id, requirement_id: keep.requirement_id, how: 'Answer 3.04: "kept for seven years"', actor_id: "nikki.parker" });
    const state = placementState(db, rfp.rfp_id);
    expect(Object.keys(state.suggested)).toEqual([insure.requirement_id]);
    expect(state.open).toBe(2);
  });

  it("reads drafts nobody has approved too, marks a place in one, and names the open instructions it found no place for (D-208)", async () => {
    const { db, rfp, keep, insure, font } = seed();
    const q = db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 4, source_label: "3.05", kind: "question", mandatory_level: "mandatory", category: "operations", requirement_text: "Describe your fonts.", normalized_requirement: "Describe your fonts." }).returning().get();
    db.insert(S.response_items).values({ rfp_id: rfp.rfp_id, requirement_id: q.requirement_id, response_text: "Every response is set in 11-point Arial.", status: "drafted" }).run();
    const seen: { input?: { answers: Array<{ source_object_id: string }> } } = {};
    const p = await suggestPlacements(db, gateway([{ about: "1.10", where: "Answer 3.04", passage: null }, { about: "1.12", where: "Answer 3.05", passage: "11-point Arial" }], seen), rfp.rfp_id, "nikki.parker", "c");
    expect(seen.input!.answers.map((a) => a.source_object_id)).toEqual(["Answer 3.04", "Answer 3.05"]);
    expect(p.map((x) => [x.requirement_id, x.draft ?? false])).toEqual([[keep.requirement_id, false], [font.requirement_id, true]]);
    const state = placementState(db, rfp.rfp_id);
    expect(state.suggested[font.requirement_id].draft).toBe(true);
    expect(state.none).toEqual([insure.requirement_id]);
  });

  it("lists every open instruction a run placed nowhere, drops one once confirmed, and lists none before any run", async () => {
    const { db, rfp, keep, insure, font } = seed();
    await suggestPlacements(db, gateway([]), rfp.rfp_id, "nikki.parker", "c");
    expect(placementState(db, rfp.rfp_id).none).toEqual([keep.requirement_id, insure.requirement_id, font.requirement_id]);
    confirmInstruction(db, { rfp_id: rfp.rfp_id, requirement_id: insure.requirement_id, how: "Certificate of insurance", actor_id: "nikki.parker" });
    expect(placementState(db, rfp.rfp_id).none).toEqual([keep.requirement_id, font.requirement_id]);
    expect(placementState(openDb(":memory:"), rfp.rfp_id).none).toEqual([]);
  });

  it("keeps a place only when Jev reads it as meeting the instruction, and a quote only when the answer says it", async () => {
    const { db, rfp, keep, insure } = seed();
    const seen: { judged?: Array<Record<string, unknown>> } = {};
    const p = await suggestPlacements(
      db,
      gateway(
        [
          { about: "1.10", where: "Answer 3.04", passage: "kept for ten years" },
          { about: "1.11", where: "Certificate of insurance", passage: null },
        ],
        seen,
        { "Certificate of insurance": 0.1 },
      ),
      rfp.rfp_id,
      "nikki.parker",
      "c",
    );
    expect(p).toEqual([{ requirement_id: keep.requirement_id, where: "Answer 3.04", passage: null, probability: 0.9 }]);
    // With no quote in its words, Jev reads the answer itself.
    expect(seen.judged![0]).toMatchObject({ instruction: keep.requirement_text, passage: "All calls are recorded and kept for seven years in Canada." });
    expect(Object.keys(placementState(db, rfp.rfp_id).suggested)).not.toContain(insure.requirement_id);
  });

  it("keeps a place Jev couldn't read, for a person to confirm as before", async () => {
    const { db, rfp, insure } = seed();
    const p = await suggestPlacements(db, gateway([{ about: "1.11", where: "Certificate of insurance", passage: null }], {}, { "Certificate of insurance": "throw" }), rfp.rfp_id, "nikki.parker", "c");
    expect(p).toEqual([{ requirement_id: insure.requirement_id, where: "Certificate of insurance", passage: null }]);
  });

  it("calls no AI when every instruction is confirmed", async () => {
    const { db, rfp, keep, insure, font } = seed();
    for (const r of [keep, insure, font]) confirmInstruction(db, { rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, how: "Cover letter", actor_id: "nikki.parker" });
    const seen: { input?: unknown } = {};
    expect(await suggestPlacements(db, gateway([], seen), rfp.rfp_id, "nikki.parker", "c")).toEqual([]);
    expect(seen.input).toBeUndefined();
  });
});
