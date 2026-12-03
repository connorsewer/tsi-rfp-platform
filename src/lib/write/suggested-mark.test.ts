import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import type { AiGateway, GenerateOptions } from "@/lib/ai-gateway/contracts";
import { stubRun } from "@/lib/ai-gateway/stub-run";
import { openDb, type Db } from "@/lib/domain/db";
import { people, requirements, response_items, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { markOnlyWrites, setSheetMark } from "@/lib/export/sheet-marks";
import { keptSuggestion, markHash, rowsToSuggest, suggestedUnmarked, suggestionView, suggestMark, suggestMarks, SUGGESTION_OLD, takeSuggestedMark } from "./suggested-mark";

const WRITER: Principal = { person_id: "writer.one", actor_id: "writer.one", role: "writer", via: "button", correlation_id: "c-1" };
const WORDS = { fully: "Fully Compliant", partial: "Partially Compliant", no: "Non-Compliant" };
const ONE_CELL = { partial: "C9", fully: "C9", no: "C9", words: WORDS, one_cell: true as const };
const ANSWER = "We keep patient data safe with encryption at rest. We partly support this through a partner for backups [0b6f3a1e-1111-4222-8333-944455556666].";
const PARTIAL = { mark: "partial" as const, reason: "The answer says a partner covers part of it.", quote: "We partly support this through a partner for backups" };

function gatewayOf(outputs: unknown[], during?: (call: number) => void): AiGateway & { calls: unknown[] } {
  const calls: unknown[] = [];
  return {
    calls,
    generate: async (task: never, input: unknown, opts: GenerateOptions) => {
      calls.push(input);
      during?.(calls.length);
      return stubRun(task, { status: "ok", failure: null, result: outputs[Math.min(calls.length, outputs.length) - 1] } as never, opts, { ai_run_id: `run-${calls.length}` });
    },
    judge: async () => {
      throw new Error("no judge");
    },
  } as unknown as AiGateway & { calls: unknown[] };
}

function seed(marks: Record<string, unknown> = ONE_CELL) {
  const db: Db = openDb(":memory:");
  db.insert(people).values({ person_id: "writer.one", name: "Pat Writer" }).run();
  const rfp = db.insert(rfp_opportunities).values({ rfp_name: "Marks", issuer_name: "Sample Health", lifecycle_state: "drafting", support_tier: "white_glove" }).returning().get();
  const r = db
    .insert(requirements)
    .values({
      rfp_id: rfp.rfp_id,
      ordinal: 0,
      category: "general",
      requirement_text: "Describe how you keep the data of patients safe.",
      normalized_requirement: "describe how you keep the data of patients safe",
      source_label: "0.03",
      answer_slot: { sheet: "Vendor Answers", cell: "D9", checksum: "x", marks: marks as never },
    })
    .returning()
    .get();
  db.insert(response_items).values({ rfp_id: rfp.rfp_id, requirement_id: r.requirement_id, response_text: ANSWER, status: "drafted" }).run();
  const row = () => db.select().from(requirements).where(eq(requirements.requirement_id, r.requirement_id)).get()!;
  const answer = () => db.select().from(response_items).where(eq(response_items.requirement_id, r.requirement_id)).get()!.response_text;
  return { db, rfp_id: rfp.rfp_id, id: r.requirement_id, row, answer };
}

describe("Signet suggests the sheet mark, a person confirms it (D-593)", () => {
  it("day one: a person's mark during Suggest again wins, a field edit keeps the suggestion current, and Export does not count the row", async () => {
    const s = seed();
    await suggestMark(s.db, gatewayOf([PARTIAL]), { rfp_id: s.rfp_id, requirement_id: s.id, correlation_id: "c" });
    expect(s.row().sheet_mark).toBeNull();
    expect(markOnlyWrites(s.row())).toEqual([]);
    // The suggestion is made old by an edit, so Suggest again runs; a person marks Non-Compliant while it does.
    s.db.update(response_items).set({ response_text: `${ANSWER} We review access each month.` }).where(eq(response_items.requirement_id, s.id)).run();
    const gateway = gatewayOf([PARTIAL], () => setSheetMark(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.id, mark: "no" }));
    await suggestMark(s.db, gateway, { rfp_id: s.rfp_id, requirement_id: s.id, correlation_id: "c" });
    // A writer edits only a field beside the answer: the words the hash reads did not change.
    s.db.update(requirements).set({ options_chosen: ["Encryption at rest"] }).where(eq(requirements.requirement_id, s.id)).run();

    expect(s.row().sheet_mark).toBe("no");
    expect(markOnlyWrites(s.row())).toEqual([{ cell: "C9", text: "Non-Compliant" }]);
    const view = suggestionView(s.row(), s.answer())!;
    expect(view).toMatchObject({ mark: "partial", word: "Partially Compliant", current: true, marked: true });
    expect(takeSuggestedMark(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.id, hash: view.hash })).toMatchObject({ ok: false });
    expect(suggestedUnmarked([s.row()], new Map([[s.id, { response_text: s.answer() }]]))).toBe(0);
    expect(rowsToSuggest(s.db, s.rfp_id)).toEqual([]);
  });

  it("Use this is the person's press, names the suggestion on its record, and is refused once the answer changed", async () => {
    const s = seed();
    await suggestMark(s.db, gatewayOf([PARTIAL]), { rfp_id: s.rfp_id, requirement_id: s.id, correlation_id: "c" });
    const seen = suggestionView(s.row(), s.answer())!;
    expect(suggestedUnmarked([s.row()], new Map([[s.id, { response_text: s.answer() }]]))).toBe(1);

    s.db.update(response_items).set({ response_text: "We fully support this ourselves." }).where(eq(response_items.requirement_id, s.id)).run();
    expect(suggestionView(s.row(), s.answer())!.current).toBe(false);
    expect(takeSuggestedMark(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.id, hash: seen.hash })).toEqual({ ok: false, message: SUGGESTION_OLD });
    expect(suggestedUnmarked([s.row()], new Map([[s.id, { response_text: s.answer() }]]))).toBe(0);
    expect(rowsToSuggest(s.db, s.rfp_id)).toEqual([s.id]);

    s.db.update(response_items).set({ response_text: ANSWER }).where(eq(response_items.requirement_id, s.id)).run();
    expect(takeSuggestedMark(s.db, WRITER, { rfp_id: s.rfp_id, requirement_id: s.id, hash: seen.hash }).ok).toBe(true);
    expect(s.row()).toMatchObject({ sheet_mark: "partial", sheet_mark_by: "writer.one" });
    const event = s.db.select().from(workflow_events).where(eq(workflow_events.event_type, "requirement.sheet_mark_set")).get()!;
    expect(event.metadata).toMatchObject({ after: "partial", suggested: { mark: "partial", ai_run_id: "run-1" } });
  });

  it("citation markers and spacing do not make a suggestion old; the buyer's choices do", () => {
    const m = ONE_CELL;
    expect(markHash(ANSWER, m)).toBe(markHash(ANSWER.replace(/ \[[^\]]+\]/, "").replace(/ /g, "  "), m));
    expect(markHash(ANSWER, m)).not.toBe(markHash(ANSWER, { ...m, words: { ...WORDS, partial: "Partly Compliant" } }));
    expect(markHash(ANSWER, m)).not.toBe(markHash(ANSWER, { partial: "D9", fully: "E9", no: "F9" } as never));
  });

  it("a quote not in the answer is dropped, and a mark the sheet lacks becomes no suggestion", () => {
    expect(keptSuggestion({ ...PARTIAL, quote: "We hold every certification." }, ONE_CELL, ANSWER)).toBeNull();
    expect(keptSuggestion({ ...PARTIAL, quote: "we PARTLY support this  through a partner for backups." }, ONE_CELL, ANSWER)?.mark).toBe("partial");
    const twoMarks = { fully: "D9", no: "E9", words: { fully: "Meets", no: "Does not meet" } };
    expect(keptSuggestion(PARTIAL, twoMarks as never, ANSWER)).toEqual({ mark: null, reason: PARTIAL.reason, quote: "" });
  });

  it("a mark whose quote is not in the answer is not stored, so the row still offers a suggestion", async () => {
    const s = seed();
    const said = await suggestMark(s.db, gatewayOf([{ ...PARTIAL, quote: "We hold every certification." }]), { rfp_id: s.rfp_id, requirement_id: s.id, correlation_id: "c" });
    expect(said.ok).toBe(false);
    expect(s.row().sheet_mark_suggested).toBeNull();
    expect(rowsToSuggest(s.db, s.rfp_id)).toEqual([s.id]);
    expect(await suggestMarks(s.db, gatewayOf([{ mark: null, reason: "The answer does not say.", quote: "" }]), { rfp_id: s.rfp_id, correlation_id: "c" })).toEqual({ suggested: 0, tried: 1 });
  });

  it("Suggest marks reads each row once, skips marked rows, and the AI is given the buyer's words for each mark", async () => {
    const s = seed();
    const gateway = gatewayOf([PARTIAL]);
    expect(await suggestMarks(s.db, gateway, { rfp_id: s.rfp_id, correlation_id: "c" })).toEqual({ suggested: 1, tried: 1 });
    expect(await suggestMarks(s.db, gateway, { rfp_id: s.rfp_id, correlation_id: "c" })).toEqual({ suggested: 0, tried: 0 });
    expect(gateway.calls).toHaveLength(1);
    expect((gateway.calls[0] as { choices: unknown }).choices).toEqual([
      { mark: "fully", words: "Fully Compliant" },
      { mark: "partial", words: "Partially Compliant" },
      { mark: "no", words: "Non-Compliant" },
    ]);
    expect(JSON.stringify(gateway.calls[0])).not.toContain("0b6f3a1e");
  });
});
