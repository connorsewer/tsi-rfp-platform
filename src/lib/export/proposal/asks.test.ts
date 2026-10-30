import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { AiGateway, GenerateOptions, JudgeResult } from "@/lib/ai-gateway/contracts";
import { stubRun } from "@/lib/ai-gateway/stub-run";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { submissionChecklist } from "@/lib/export/submission";
import { askSources, asksView, checkPart, editAsks, letterText, markAsk, summaryCovers, undoAsksEdit } from "./asks";
import { buildProposal, proposalSettings, saveProposalSettings } from "./build";

// D-269: what the RFP asks the letter and the summary to say, beside the boxes on Draft › Proposal.

const SENTENCES = {
  categories: "The cover letter shall specify at a minimum, the categories for which the response is being submitted.",
  accept: "The submission of a signed submission will confirm acceptance of all requirements, terms, and conditions of the RFI unless specific exceptions are requested.",
  background: "The Executive Summary section should present an introduction and general description of the company's background and nature of business activities.",
  objectives: "This section should also provide a statement of the Respondent's understanding of the major objectives of the RFI.",
  readers: "The summary should be readily understandable by non-technical persons at the management level.",
};

function seed() {
  const db: Db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Collections", issuer_name: "Cedar Plains", lifecycle_state: "drafting" as never }).returning().get();
  const row = (ordinal: number, text: string, extra: Partial<typeof S.requirements.$inferInsert> = {}) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal, category: "general", requirement_text: text, normalized_requirement: `r${ordinal}`, ...extra }).returning().get();
  const heading = row(0, "Submission Cover Letter & Executive Summary", { kind: "heading", heading_level: 1, source_label: "1" });
  const letter = row(1, `${SENTENCES.categories} ${SENTENCES.accept}`, { source_label: "1.1" });
  const summary = row(2, `${SENTENCES.background} ${SENTENCES.objectives} ${SENTENCES.readers}`, { source_label: "1.2" });
  row(3, "Scope of Work", { kind: "heading", heading_level: 1, source_label: "2" });
  row(4, "Describe your collection process.", { source_label: "2.1" });
  return { db, rfp_id: rfp.rfp_id, heading, letter, summary };
}

type Read = { part: "letter" | "summary"; kind: "content" | "commitment" | "style"; words: string; quote: string; source: string };

function gatewayOf(asks: Read[], covered: (state: Record<string, unknown>) => number | null): AiGateway & { judged: Record<string, unknown>[]; generated: number } {
  const g = {
    judged: [] as Record<string, unknown>[],
    generated: 0,
    generate: async (task: never, _input: unknown, opts: GenerateOptions) => {
      g.generated++;
      return stubRun(task, { status: "ok", failure: null, result: { asks } } as never, opts, { ai_run_id: `read-${g.generated}` });
    },
    judge: async (state: Record<string, unknown>): Promise<JudgeResult> => {
      g.judged.push(state);
      const p = covered(state);
      if (p === null) throw new Error("judge down");
      return { adapter: "typesafe", calibrated: true, answers: [{ kind: "noul", id: "covered", probability: p }], usage: { input_tokens: 1, output_tokens: 1 } as never, ai_run_id: `judge-${g.judged.length}` };
    },
  };
  return g as unknown as AiGateway & { judged: Record<string, unknown>[]; generated: number };
}

function reads(s: ReturnType<typeof seed>): Read[] {
  return [
    { part: "letter", kind: "content", words: "The categories this response is submitted for", quote: "the categories for which the response is being submitted", source: s.letter.requirement_id },
    { part: "letter", kind: "commitment", words: "Accepts all terms, or names the exceptions", quote: "will confirm acceptance of all requirements, terms, and conditions", source: s.letter.requirement_id },
    { part: "summary", kind: "content", words: "The company's background", quote: "general description of the company's background", source: s.summary.requirement_id },
    { part: "summary", kind: "content", words: "Understanding of the RFI's major objectives", quote: "understanding of the major objectives of the RFI", source: s.summary.requirement_id },
    { part: "summary", kind: "style", words: "Readable by non-technical managers", quote: "readily understandable by non-technical persons", source: s.summary.requirement_id },
    // Not the RFP's words: dropped, never guessed.
    { part: "summary", kind: "content", words: "Pricing", quote: "a full price schedule", source: s.summary.requirement_id },
  ];
}

const name = (id: string) => (id === "joanna.neal" ? "Joanna Neal" : id);

function writeSummary(db: Db, rfp_id: string, summary: string) {
  const now = proposalSettings(db, rfp_id).settings;
  saveProposalSettings(db, { rfp_id, actor_id: "joanna.neal", choices: { ...now, fields: { ...now.fields, lead: "", summary } } });
}

describe("what the RFP asks the letter and summary for (D-269)", () => {
  it("reads the rows that name the letter or summary, and the rows under a heading that does", () => {
    const s = seed();
    expect(askSources(s.db, s.rfp_id)).toEqual([
      expect.objectContaining({ requirement_id: s.letter.requirement_id, label: "1", title: "Submission Cover Letter & Executive Summary" }),
      expect.objectContaining({ requirement_id: s.summary.requirement_id, label: "1" }),
    ]);
  });

  it("shows nothing spent before a person checks, then reads once and checks only what the words must say", async () => {
    const s = seed();
    const before = asksView(s.db, s.rfp_id, "summary", name)!;
    expect(before).toMatchObject({ read: false, asks: [], checked_at: null, running: false });
    expect(before.from[0]).toMatchObject({ label: "1", title: "Submission Cover Letter & Executive Summary" });

    writeSummary(s.db, s.rfp_id, "TSI has served public agencies since 1989 as a collections partner.");
    const gw = gatewayOf(reads(s), (state) => (String(state.ask).includes("background") ? 0.93 : 0.12));
    expect(await checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "summary", correlation_id: "c1" })).toMatchObject({ ok: true, message: "Checked. Signet does not see 1 of them in the summary." });
    // Only the two content asks went to the judge; the style ask never does, and the made-up quote was dropped.
    expect(gw.judged.map((j) => j.ask)).toEqual(["The company's background", "Understanding of the RFI's major objectives"]);
    const read = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposal.asks_read")).get()!;
    expect(read.metadata).toMatchObject({ dropped: 1, ai_run_id: "read-1" });

    const v = asksView(s.db, s.rfp_id, "summary", name)!;
    expect(v.asks.map((a) => [a.words, a.state])).toEqual([
      ["The company's background", "covered"],
      ["Understanding of the RFI's major objectives", "missing"],
      ["Readable by non-technical managers", "unchecked"],
    ]);
    expect(v).toMatchObject({ read: true, stale: false });
    expect(v.from[0].sentences.find((x) => x.text === SENTENCES.objectives)?.mine).toBe(true);
    expect(v.from[0].sentences.find((x) => x.text === SENTENCES.categories)?.mine).toBe(false);

    // A second check reads the RFP's words again only when they changed.
    await checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "letter", correlation_id: "c2" });
    expect(gw.generated).toBe(1);

    // New words make the check stale until someone checks again.
    writeSummary(s.db, s.rfp_id, "TSI understands Cedar Plains wants to recover more.");
    expect(asksView(s.db, s.rfp_id, "summary", name)!.stale).toBe(true);
  });

  it("shares one read when the letter and the summary are checked at once", async () => {
    const s = seed();
    writeSummary(s.db, s.rfp_id, "TSI has served public agencies since 1989.");
    const gw = gatewayOf(reads(s), () => 0.95);
    await Promise.all([
      checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "letter", correlation_id: "c1" }),
      checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "summary", correlation_id: "c2" }),
    ]);
    expect(gw.generated).toBe(1);
    expect(s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "proposal.asks_read")).all()).toHaveLength(1);
    for (const part of ["letter", "summary"] as const) {
      expect(asksView(s.db, s.rfp_id, part, name)!.asks.filter((a) => a.kind === "content").every((a) => a.state === "covered")).toBe(true);
    }
  });

  it("marks the letter's check stale when the RFP's facts it prints change", async () => {
    const s = seed();
    await checkPart(s.db, gatewayOf(reads(s), () => 0.95), { rfp_id: s.rfp_id, part: "letter", correlation_id: "c1" });
    expect(asksView(s.db, s.rfp_id, "letter", name)!.stale).toBe(false);
    s.db.update(S.rfp_opportunities).set({ rfp_name: "Collections and Recovery" }).where(eq(S.rfp_opportunities.rfp_id, s.rfp_id)).run();
    expect(asksView(s.db, s.rfp_id, "letter", name)!.stale).toBe(true);
  });

  it("checks the letter as the file prints it", async () => {
    const s = seed();
    const text = await letterText((await buildProposal(s.db, s.rfp_id)).buffer);
    expect(text).toMatch(/Evaluation Committee/);
    expect(text).not.toMatch(/Executive Summary/i);
  });

  it("never ticks a commitment; a person does, and can take it back", async () => {
    const s = seed();
    await checkPart(s.db, gatewayOf(reads(s), () => 0.95), { rfp_id: s.rfp_id, part: "letter", correlation_id: "c1" });
    const commit = asksView(s.db, s.rfp_id, "letter", name)!.asks.find((a) => a.kind === "commitment")!;
    expect(commit).toMatchObject({ state: "unchecked" });
    expect(markAsk(s.db, { rfp_id: s.rfp_id, part: "letter", ask_id: commit.id, kind: "done_in_word", actor_id: "joanna.neal" }).ok).toBe(false);
    expect(markAsk(s.db, { rfp_id: s.rfp_id, part: "letter", ask_id: commit.id, kind: "confirmed", actor_id: "joanna.neal" }).ok).toBe(true);
    expect(asksView(s.db, s.rfp_id, "letter", name)!.asks.find((a) => a.kind === "commitment")).toMatchObject({ state: "confirmed", by: "Joanna Neal" });
    markAsk(s.db, { rfp_id: s.rfp_id, part: "letter", ask_id: commit.id, kind: "cleared", actor_id: "joanna.neal" });
    expect(asksView(s.db, s.rfp_id, "letter", name)!.asks.find((a) => a.kind === "commitment")).toMatchObject({ state: "unchecked" });
  });

  it("lets a person say a content ask is done in Word, with their name", async () => {
    const s = seed();
    await checkPart(s.db, gatewayOf(reads(s), () => 0.1), { rfp_id: s.rfp_id, part: "letter", correlation_id: "c1" });
    const ask = asksView(s.db, s.rfp_id, "letter", name)!.asks.find((a) => a.kind === "content")!;
    expect(ask.state).toBe("missing");
    markAsk(s.db, { rfp_id: s.rfp_id, part: "letter", ask_id: ask.id, kind: "done_in_word", actor_id: "joanna.neal" });
    expect(asksView(s.db, s.rfp_id, "letter", name)!.asks.find((a) => a.id === ask.id)).toMatchObject({ state: "done", by: "Joanna Neal" });
  });

  it("keeps a person's own list, which Undo puts back, and gives the summary writer what to cover", async () => {
    const s = seed();
    writeSummary(s.db, s.rfp_id, "TSI has served public agencies since 1989.");
    await checkPart(s.db, gatewayOf(reads(s), () => 0.9), { rfp_id: s.rfp_id, part: "summary", correlation_id: "c1" });
    const [background, objectives] = asksView(s.db, s.rfp_id, "summary", name)!.asks;
    const r = editAsks(s.db, { rfp_id: s.rfp_id, part: "summary", lines: [{ id: background.id, words: background.words }, { id: objectives.id, words: "What Cedar Plains wants from the RFI" }, { id: null, words: "Our Canadian contact centers" }], actor_id: "joanna.neal" });
    expect(r).toMatchObject({ ok: true, event_id: expect.any(String) });
    const v = asksView(s.db, s.rfp_id, "summary", name)!;
    // A line left as it was keeps its check; a reworded one is checked afresh; the style ask stays.
    expect(v.asks.map((a) => [a.words, a.kind, a.state])).toEqual([
      ["The company's background", "content", "covered"],
      ["What Cedar Plains wants from the RFI", "content", "unchecked"],
      ["Our Canadian contact centers", "content", "unchecked"],
      ["Readable by non-technical managers", "style", "unchecked"],
    ]);
    expect(summaryCovers(s.db, s.rfp_id).map((t) => t.text)).toEqual(["The company's background", "What Cedar Plains wants from the RFI", "Our Canadian contact centers"]);
    expect(undoAsksEdit(s.db, { rfp_id: s.rfp_id, event_id: r.event_id!, actor_id: "joanna.neal" }).ok).toBe(true);
    expect(asksView(s.db, s.rfp_id, "summary", name)!.asks.map((a) => a.id)).toContain(objectives.id);
  });

  it("puts an advisory row on the submission checklist that never blocks", async () => {
    const s = seed();
    const row = () => submissionChecklist(s.db, s.rfp_id).find((i) => i.key === "rfp_asks");
    expect(row()).toMatchObject({ ok: false, blocking: false, advisory: true, unchecked: true, lines: [{ text: "Check on Draft › Proposal" }] });
    writeSummary(s.db, s.rfp_id, "TSI has served public agencies since 1989.");
    const gw = gatewayOf(reads(s), (state) => (String(state.ask).includes("objectives") ? 0.1 : 0.95));
    await checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "letter", correlation_id: "c1" });
    await checkPart(s.db, gw, { rfp_id: s.rfp_id, part: "summary", correlation_id: "c2" });
    expect(row()).toMatchObject({ ok: false, blocking: false, lines: [{ text: "Not in the summary: understanding of the RFI's major objectives", href: `/rfps/${s.rfp_id}/drafting/proposal#proposal-summary-asks` }] });
    expect(row()!.unchecked).toBeUndefined();
    expect(row()!.detail).toMatch(/One commitment for a person to check/);
  });

  it("says nothing when the RFP asks nothing of the letter or summary", () => {
    const db: Db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "x", issuer_name: "y", lifecycle_state: "drafting" as never }).returning().get();
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 0, category: "general", requirement_text: "Describe your process.", normalized_requirement: "a" }).run();
    expect(asksView(db, rfp.rfp_id, "letter", name)).toBeNull();
    expect(submissionChecklist(db, rfp.rfp_id).find((i) => i.key === "rfp_asks")).toBeUndefined();
  });
});
