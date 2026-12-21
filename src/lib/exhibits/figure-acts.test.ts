import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { readView } from "@/lib/ask/views";
import { currentResponse } from "@/lib/domain/latest-version";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { figureLine } from "./figures";
import { changeFigures, editResponse, writeResponse } from "@/lib/review/states";
import { answersUsing, moveFigureIn, putFigure, takeFigureOut } from "./figure-work";
import { exhibitsOf } from "./read";
import { addExhibit, putBackExhibit, takeOffExhibit } from "./work";

// D-233: a graphic inside an answer. Files land in a folder this test owns, never data/exhibits.
const temp = vi.hoisted(() => ({ exhibits: "" }));
vi.mock("./store", async (importOriginal) => {
  const real = await importOriginal<typeof import("./store")>();
  return { ...real, storeVersion: (db: Db, input: Parameters<typeof real.storeVersion>[1], opts: Parameters<typeof real.storeVersion>[2] = {}) => real.storeVersion(db, input, { ...opts, dir: temp.exhibits }) };
});
temp.exhibits = fs.mkdtempSync(path.join(os.tmpdir(), "figures-"));
afterAll(() => fs.rmSync(temp.exhibits, { recursive: true, force: true }));

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==", "base64");
const PDF = Buffer.from("%PDF-1.4\n%fake\n");
const WORDS = "TSI runs a written security program.\n\nIt is audited every year.";

/** An RFP in drafting with an answer of two paragraphs, a File upload row, and a picture on the RFP. */
function setup() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-joana", name: "Joana Neal" }]).run();
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "FAU RFP", issuer_name: "FAU", lifecycle_state: "drafting", proposal_writer_ids: ["joana.neal"] }).returning().get().rfp_id;
  const q = (ordinal: number, label: string, text: string, response_type: "narrative" | "file_upload" = "narrative") =>
    db.insert(S.requirements).values({ rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "other", kind: "question", source_label: label, response_type, status: "drafted" }).returning().get();
  const security = q(0, "3.1", "Describe your security program.");
  const audit = q(1, "3.2", "Upload your latest audit.", "file_upload");
  db.insert(S.response_items).values({ rfp_id, requirement_id: security.requirement_id, version: 1, response_text: WORDS, status: "drafted" }).run();
  const add = (name: string, bytes: Buffer) => {
    const r = addExhibit(db, { rfp_id, actor_id: "joana.neal", name, bytes, how: "upload" });
    if (!r.ok) throw new Error(r.message);
    return r.exhibit_id!;
  };
  const chart = add("Org chart.png", PNG);
  return { db, rfp_id, security, audit, chart, add };
}

const text = (s: ReturnType<typeof setup>) => currentResponse(s.db, s.security.requirement_id)!.response_text;
const put = (s: ReturnType<typeof setup>, after: number | null = 1) => putFigure(s.db, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, after, actor_id: "joana.neal" });

function turnOf(db: Db, rfp_id: string): { turn_id: string; asAsk: Principal } {
  const base: Principal = { ...JOANA, via: "ask", correlation_id: "ask.joana.neal" };
  const opened = openConversation(db, base, { scope: "rfp", rfp_id, title: "Graphics" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Put the org chart in 3.1." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(db, started.turn_id, "done");
  return { turn_id: started.turn_id, asAsk: { ...base, correlation_id: started.turn_id, turn_id: started.turn_id } };
}

const run = async (db: Db, name: keyof typeof REGISTRY, principal: Principal, input: unknown) => {
  const result = await runAction(REGISTRY[name] as unknown as ActionDef, principal, input, { db });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  return result;
};

async function pages(db: Db, rfp_id: string) {
  const reader: Principal = { ...JOANA, via: "ask", correlation_id: "read" };
  const out: Record<string, unknown> = {};
  for (const p of [`/rfps/${rfp_id}/exhibits`, `/rfps/${rfp_id}/drafting`, `/rfps/${rfp_id}`]) {
    const read = await readView(db, reader, p);
    expect(read, p).toMatchObject({ ok: true });
    out[p] = (read as { data: unknown }).data;
  }
  return out;
}

describe("a graphic in an answer", () => {
  it("goes in after the paragraph chosen, as the answer's next version with the words as they were", () => {
    const s = setup();
    expect(put(s)).toMatchObject({ ok: true, message: "Org chart.png is in 3.1's answer." });
    expect(text(s)).toBe(`TSI runs a written security program.\n\n${figureLine(s.chart)}\n\nIt is audited every year.`);
    expect(currentResponse(s.db, s.security.requirement_id)!.version).toBe(2);
    expect(answersUsing(s.db, s.rfp_id, s.chart)).toMatchObject([{ label: "3.1", after: 1 }]);
    expect(exhibitsOf(s.db, s.rfp_id)[0]).toMatchObject({ in_answers: [expect.objectContaining({ requirement_id: s.security.requirement_id })] });
  });

  it("refuses what is not a picture, a File upload row, and a graphic already in the answer", () => {
    const s = setup();
    const pdf = s.add("Audit.pdf", PDF);
    expect(putFigure(s.db, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: pdf, after: null, actor_id: "joana.neal" })).toMatchObject({ ok: false, message: expect.stringContaining("is not a picture") });
    expect(putFigure(s.db, { rfp_id: s.rfp_id, requirement_id: s.audit.requirement_id, exhibit_id: s.chart, after: null, actor_id: "joana.neal" })).toMatchObject({ ok: false, message: expect.stringContaining("takes a file") });
    put(s);
    expect(put(s)).toMatchObject({ ok: false, message: expect.stringContaining("already in") });
  });

  it("asks whether it is a picture the answer can show only when it goes in, not when it moves or comes out", () => {
    const s = setup();
    put(s, 0);
    // The row turns into a File upload after the graphic went in: putting one in is refused, moving and taking out are not.
    s.db.update(S.requirements).set({ response_type: "file_upload" }).where(eq(S.requirements.requirement_id, s.security.requirement_id)).run();
    const at = { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, actor_id: "joana.neal" };
    expect(put(s)).toMatchObject({ ok: false, message: expect.stringContaining("takes a file") });
    expect(moveFigureIn(s.db, { ...at, way: "down" })).toMatchObject({ ok: true });
    expect(takeFigureOut(s.db, at)).toMatchObject({ ok: true });
    expect(text(s)).toBe(WORDS);
  });

  it("reads as [Graphic: name] in Ask, and counts only the words", async () => {
    const s = setup();
    put(s, null);
    const read = await readView(s.db, { ...JOANA, via: "ask", correlation_id: "read" }, `/rfps/${s.rfp_id}/drafting?requirement=${s.security.requirement_id}`);
    const answer = (read as { data: { open: { answer: { text: string; characters: number } } } }).data.open.answer;
    expect(answer.text).toContain("[Graphic: Org chart.png]");
    expect(answer.text).not.toContain("[[figure:");
    expect(answer.characters).toBe(WORDS.length);
  });

  it("comes out of every answer when its exhibit is taken off the RFP, and goes back where it was", () => {
    const s = setup();
    put(s);
    const off = takeOffExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: s.chart, actor_id: "joana.neal" });
    expect(off).toMatchObject({ ok: true, message: expect.stringContaining("out of 3.1's answer") });
    expect(text(s)).toBe(WORDS);
    expect(putBackExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: s.chart, actor_id: "joana.neal" })).toMatchObject({ ok: true });
    expect(text(s)).toBe(`TSI runs a written security program.\n\n${figureLine(s.chart)}\n\nIt is audited every year.`);
  });

  it("moves one block and is taken out by its acts, each saying what it did", async () => {
    const s = setup();
    put(s);
    const by: Principal = { ...JOANA, via: "button", correlation_id: "page-1" };
    await run(s.db, "answer_figure_move", by, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, way: "down" });
    expect(text(s).endsWith(figureLine(s.chart))).toBe(true);
    await run(s.db, "answer_figure_remove", { ...by, correlation_id: "page-2" }, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart });
    expect(text(s)).toBe(WORDS);
    const last = s.db.select().from(S.workflow_events).orderBy(desc(S.workflow_events.sequence)).get()!;
    expect(last).toMatchObject({ event_type: "response_item.edited", metadata: expect.objectContaining({ figure: "removed", exhibit_id: s.chart }) });
  });
});

/** Undo this turn on a graphic's acts (undo.test.ts's OWN_FILE): the version the act saved is withdrawn. */
describe("Undo this turn on a graphic's acts", () => {
  const CASES: Record<string, { before?: (s: ReturnType<typeof setup>) => void; input: (s: ReturnType<typeof setup>) => Record<string, unknown> }> = {
    answer_figure_insert: { input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, after: 1 }) },
    answer_figure_remove: { before: (s) => void put(s), input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart }) },
    answer_figure_move: { before: (s) => void put(s), input: (s) => ({ rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, way: "up" }) },
  };

  for (const [name, c] of Object.entries(CASES)) {
    it(`${name}: Undo this turn puts every page back as it was, reversing each event the act wrote`, async () => {
      const s = setup();
      c.before?.(s);
      const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
      const before = await pages(s.db, s.rfp_id);
      const textBefore = text(s);
      const logBefore = s.db.select().from(S.workflow_events).all().length;
      await run(s.db, name as keyof typeof REGISTRY, asAsk, c.input(s));
      const wrote = s.db.select().from(S.workflow_events).all().slice(logBefore).filter((e) => e.actor_type !== "system");
      expect(wrote.length).toBeGreaterThan(0);
      expect(text(s)).not.toBe(textBefore);

      vi.stubEnv("ASK_ACTS", "");
      const undone = undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-1" }, turn_id);
      expect(undone).toMatchObject({ ok: true, kept: [] });
      expect(text(s)).toBe(textBefore);
      expect(await pages(s.db, s.rfp_id)).toEqual(before);
    });
  }

  it("leaves a graphic someone has edited around since, as they left it", async () => {
    const s = setup();
    const { turn_id, asAsk } = turnOf(s.db, s.rfp_id);
    await run(s.db, "answer_figure_insert", asAsk, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, exhibit_id: s.chart, after: null });
    const latest = currentResponse(s.db, s.security.requirement_id)!;
    s.db.update(S.response_items).set({ response_text: `${latest.response_text}\n\nOne more line.` }).where(eq(S.response_items.response_item_id, latest.response_item_id)).run();
    const undone = undoTurn(s.db, { ...JOANA, via: "button", correlation_id: "undo-1" }, turn_id);
    expect(undone).toMatchObject({ ok: false });
    expect(text(s)).toContain(figureLine(s.chart));
  });
});

// D-459: an edit save holds the same rules for a graphic as Put a picture in, so the editor can put one in.
describe("a graphic saved with an edit", () => {
  const edit = (s: ReturnType<typeof setup>, response_text: string) =>
    runAction(REGISTRY.answer_edit as unknown as ActionDef, { ...JOANA, via: "button", correlation_id: "edit" }, { rfp_id: s.rfp_id, requirement_id: s.security.requirement_id, version: currentResponse(s.db, s.security.requirement_id)!.version, response_text }, { db: s.db });

  it("keeps a picture on the RFP", async () => {
    const s = setup();
    expect(await edit(s, `${WORDS}\n\n${figureLine(s.chart)}`)).toMatchObject({ ok: true });
    expect(text(s)).toContain(figureLine(s.chart));
  });

  it("refuses a file that is not a picture, another RFP's graphic, one taken off, and the same graphic twice", async () => {
    const s = setup();
    const pdf = s.add("Audit.pdf", PDF);
    expect(await edit(s, `${WORDS}\n\n${figureLine(pdf)}`)).toMatchObject({ ok: false, message: expect.stringContaining("is not a picture") });
    expect(await edit(s, `${WORDS}\n\n${figureLine("not-on-this-rfp")}`)).toMatchObject({ ok: false, message: expect.stringContaining("not on this RFP") });
    expect(await edit(s, `${figureLine(s.chart)}\n\n${WORDS}\n\n${figureLine(s.chart)}`)).toMatchObject({ ok: false, message: expect.stringContaining("only once") });
    const off = s.add("Old chart.png", Buffer.concat([PNG, Buffer.from([0])]));
    takeOffExhibit(s.db, { rfp_id: s.rfp_id, exhibit_id: off, actor_id: "joana.neal" });
    expect(await edit(s, `${WORDS}\n\n${figureLine(off)}`)).toMatchObject({ ok: false, message: expect.stringContaining("not on this RFP") });
    expect(currentResponse(s.db, s.security.requirement_id)!.version).toBe(1);
  });

  it("leaves a graphic the answer already had as it is", async () => {
    const s = setup();
    put(s);
    expect(await edit(s, `${text(s)}\n\nOne more line.`)).toMatchObject({ ok: true });
  });
});

// D-459 (Code review): the rules hold wherever an answer's text is saved, not only on the page's edit.
describe("a picture saved by any way in", () => {
  it("is refused in an agent's or an expert's edit, a figure act's save and a first answer, as on the page", () => {
    const s = setup();
    const pdf = s.add("Audit.pdf", PDF);
    const a = currentResponse(s.db, s.security.requirement_id)!;
    expect(editResponse(s.db, { response_item_id: a.response_item_id, response_text: `${WORDS}\n\n${figureLine(pdf)}`, actor_id: "agent.key" })).toMatchObject({ ok: false, error: expect.stringContaining("is not a picture") });
    expect(changeFigures(s.db, { response_item_id: a.response_item_id, response_text: `${WORDS}\n\n${figureLine("elsewhere")}`, actor_id: "joana.neal", change: { figure: "inserted", exhibit_id: "elsewhere", exhibit: "x" } })).toMatchObject({ ok: false, error: expect.stringContaining("not on this RFP") });
    const q = s.db.insert(S.requirements).values({ rfp_id: s.rfp_id, ordinal: 2, requirement_text: "Describe staffing.", normalized_requirement: "Describe staffing.", category: "other", kind: "question", source_label: "3.3", response_type: "narrative", status: "drafted" }).returning().get();
    expect(writeResponse(s.db, { rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: `Words.\n\n${figureLine(pdf)}`, actor_id: "joana.neal" })).toMatchObject({ ok: false, error: expect.stringContaining("is not a picture") });
    expect(writeResponse(s.db, { rfp_id: s.rfp_id, requirement_id: q.requirement_id, response_text: `Words.\n\n${figureLine(s.chart)}`, actor_id: "joana.neal" })).toMatchObject({ ok: true });
  });
});
