import { describe, expect, it } from "vitest";
import { keepAsk, sentences } from "./answer";
import { settled } from "./turn-view";
import { mergeLatest, perFrame, withActs, withTurn } from "./use-ask";
import { clockFrom, elapsed, liveVerb, seconds, untilNextSecond, verb, type ToolPart } from "./work-line";
import type { Part, ShownTurn } from "./use-ask";

// WO-ask step 1: the pieces of the panel that decide what a person sees.

const turn = (turn_id: string, extra: Partial<ShownTurn> = {}): ShownTurn => ({
  turn_id,
  status: "done",
  note: null,
  started_at: "2026-10-09T15:00:00.000Z",
  finished_at: null,
  spent_usd: 0,
  replaces_turn_id: null,
  retries: 0,
  wrote: null,
  question: `Question ${turn_id}`,
  context: null,
  parts: [],
  live: false,
  ...extra,
});
const ids = (turns: ShownTurn[]) => turns.map((t) => t.turn_id);

const tool = (name: string, state: ToolPart["state"], input: Record<string, unknown> = {}, output?: Record<string, unknown>) =>
  ({ type: `tool-${name}`, toolCallId: `c-${name}`, state, input, output }) as unknown as Part;

describe("the panel", () => {
  it("shows live text a whole sentence at a time", () => {
    expect(settled("Two are due. The third is wai")).toBe("Two are due.");
    expect(settled("Due Friday? Yes. Pricing")).toBe("Due Friday? Yes.");
    expect(settled("Line one\nline tw")).toBe("Line one");
    expect(settled("Nothing whole yet")).toBe("");
  });

  // Review finding 5: each settled sentence is its own span, so only the new one fades in.
  it("breaks live text into the sentences that settle in one by one", () => {
    expect(sentences("Two are due. The third? Yes: Dana has it.")).toEqual(["Two are due. ", "The third? ", "Yes: ", "Dana has it."]);
    expect(sentences("Due at 1:30 on Friday.")).toEqual(["Due at 1:30 on Friday."]);
    expect(sentences("Line one\nline two.")).toEqual(["Line one\n", "line two."]);
    expect(sentences("")).toEqual([]);
    // A sentence already shown keeps its place when the next arrives, so it isn't drawn in again.
    expect(sentences("A. B.").slice(0, 1)).toEqual(sentences("A. B. C.").slice(0, 1));
  });

  // Review finding 2: a stream's chunks land once a frame, not once a chunk.
  it("gathers a frame's changes into one update, the latest of each winning", () => {
    const applied: Array<{ parts?: number; meter?: number }> = [];
    const frames: Array<() => void> = [];
    const batch = perFrame<{ parts?: number; meter?: number }>(
      (patch) => applied.push(patch),
      (run) => frames.push(run),
      () => {},
    );
    batch.push({ parts: 1 });
    batch.push({ meter: 5 });
    batch.push({ parts: 2 });
    expect(applied).toEqual([]);
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(applied).toEqual([{ parts: 2, meter: 5 }]);
    batch.push({ parts: 3 });
    expect(frames).toHaveLength(2);
    // The stream ended: what waits lands at once, and the frame it was waiting for does nothing.
    batch.flush();
    frames[1]();
    expect(applied).toEqual([{ parts: 2, meter: 5 }, { parts: 3 }]);
  });

  it("keeps Ask open when it follows a link", () => {
    expect(keepAsk("/rfps/r1/plan?section=3#owners", "c-1")).toBe("/rfps/r1/plan?section=3&ask=c-1#owners");
    expect(keepAsk("/today?ask=old", "c-2")).toBe("/today?ask=c-2");
  });

  it("says what Ask is doing in words", () => {
    expect(liveVerb([])).toBe("Reading your question");
    expect(liveVerb([tool("page_read", "input-available", { path: "/rfps/r1/plan" })])).toBe("Reading a page");
    expect(liveVerb([tool("library_search", "input-available", { query: "SOC 2" })])).toBe("Searching the library for “SOC 2”");
    expect(liveVerb([tool("file_read", "input-available", { file_id: "f1" })])).toBe("Reading a file in the package");
    expect(liveVerb([{ type: "step-start" }, { type: "text", text: "Two", state: "streaming" } as Part])).toBe("Writing the answer");
    expect(verb(tool("page_read", "output-available", { path: "/rfps/r1/plan" }, { ok: true, page: "Plan & assign" }) as unknown as ToolPart, true)).toBe("Read Plan & assign");
  });

  // WO-ask step 2: an act is named as a change, never as looking something up.
  it("says what an act did: ran, put on a card, or refused", () => {
    const act = (output?: Record<string, unknown>) => tool("plan_add_task", output ? "output-available" : "input-available", { title: "Book the courier" }, output) as unknown as ToolPart;
    expect(verb(act(), false)).toBe("Making a change");
    expect(liveVerb([act() as unknown as Part])).toBe("Making a change");
    expect(verb(act({ ok: true, card: { id: "c1", says: "Add it", undo: "none" } }), true)).toBe("Put a change on a card for you");
    expect(verb(act({ ok: true, did: "Mark a section ready for review", said: "3.3 is ready for review." }), true)).toBe("3.3 is ready for review");
    expect(verb(act({ ok: true, did: "Mark a section ready for review", said: null }), true)).toBe("Ran “Mark a section ready for review”");
    expect(verb(act({ ok: false, code: "not_allowed", error: "No." }), true)).toBe("Tried to make a change");
  });

  // S2b: an act that proposes words is named by what it proposed, or by the answer it left alone.
  it("says what an act that proposes words did", () => {
    const revise = (output?: Record<string, unknown>) => tool("answer_revise", output ? "output-available" : "input-available", { requirement_id: "q1", note: "Shorter." }, output) as unknown as ToolPart;
    expect(verb(revise(), false)).toBe("Drafting new words");
    expect(verb(revise({ ok: true, proposed: { change_id: "pc-1", label: "3.3" } }), true)).toBe("Proposed new words for 3.3");
    expect(verb(revise({ ok: true, left: { label: "3.3", why: "It's approved, so it stays as it is." } }), true)).toBe("Left 3.3 as it is");
    expect(verb(revise({ ok: false, code: "over_allowance", error: "No." }), true)).toBe("Tried to draft new words");
  });

  it("keeps the same cards and undo state when a read changes none, so the turns don't draw again on each poll", () => {
    const card = { id: "c1", title: "Add a task", says: "Add it", undo: "none" as const, lasting: "It stays.", source: null, decision: "pending" as const, held: null };
    const shown = { cards: { c1: card }, changes: {}, read_from: null, undo: { t1: { open: 1, undone: 0 } } };
    expect(withActs(shown, { cards: { c1: { ...card } }, undo: { t1: { open: 1, undone: 0 } } })).toEqual(shown);
    expect(withActs(shown, { cards: { c1: { ...card } } }).cards).toBe(shown.cards);
    expect(withActs(shown, {}).cards).toBe(shown.cards);
    expect(withActs(shown, { undo: { t1: { open: 1, undone: 0 } } }).undo).toBe(shown.undo);
    const pressed = withActs(shown, { cards: { c1: { ...card, decision: "accepted" } } });
    expect(pressed.cards).not.toBe(shown.cards);
    expect(pressed.cards.c1.decision).toBe("accepted");
    const undone = withActs(shown, { undo: { t1: { open: 0, undone: 1 } } });
    expect(undone.undo).toEqual({ t1: { open: 0, undone: 1 } });
    expect(undone.cards).toBe(shown.cards);
    // What the conversation read only grows: a read that names nothing keeps it.
    expect(withActs({ ...shown, read_from: "an RFP's own files" }, { read_from: null }).read_from).toBe("an RFP's own files");
  });

  // H7: a long conversation loads its latest turns, and earlier ones when the person asks.
  it("keeps the earlier turns a person loaded when the latest are read again, and the turn it is streaming as it streams", () => {
    const shown = [turn("t1"), turn("t2"), turn("t3"), turn("t4", { status: "running", live: true, parts: [{ type: "text", text: "Two are" } as Part] })];
    const saved = [turn("t3"), turn("t4", { status: "running" })];
    const streaming = mergeLatest(shown, saved, "t4");
    expect(ids(streaming.turns)).toEqual(["t1", "t2", "t3", "t4"]);
    expect(streaming.kept).toBe(true);
    expect(streaming.turns[3].live).toBe(true);

    // Once the stream ends, the saved copy takes its place.
    const after = mergeLatest(shown, [turn("t3"), turn("t4", { status: "done" })], null);
    expect(after.turns[3]).toMatchObject({ turn_id: "t4", status: "done", live: false });

    // A first read, or another conversation, keeps nothing from before.
    expect(mergeLatest([], saved, null)).toEqual({ turns: saved, kept: false });
    expect(mergeLatest([turn("x1")], saved, null).turns).toEqual(saved);
    expect(mergeLatest(shown, [], null)).toEqual({ turns: [], kept: false });
  });

  it("puts a turn read back by its id in its place", () => {
    const running = [turn("t1"), turn("t2", { status: "running" })];
    expect(withTurn(running, turn("t2", { status: "done", spent_usd: 0.02 }))).toEqual([turn("t1"), turn("t2", { status: "done", spent_usd: 0.02 })]);
    expect(ids(withTurn(running, turn("t3")))).toEqual(["t1", "t2", "t3"]);
  });

  it("keeps the key a turn was sent with when its saved copy replaces it (review on #459)", () => {
    const sent = [turn("t1"), turn("t2", { status: "running", key: "sent-a" })];
    expect(withTurn(sent, turn("t2", { status: "done" }))[1].key).toBe("sent-a");
    expect(withTurn(sent, turn("t1", { status: "done" }))[0].key).toBeUndefined();
    expect(mergeLatest(sent, [turn("t1"), turn("t2", { status: "done" })], null).turns.map((t) => t.key)).toEqual([undefined, "sent-a"]);
  });
});

describe("the running line's clock (R4a)", () => {
  const at = Date.parse("2026-10-09T15:00:00.000Z");

  it("counts whole seconds from Enter, never below zero", () => {
    expect(elapsed(at, at)).toBe(0);
    expect(elapsed(at, at + 999)).toBe(0);
    expect(elapsed(at, at + 1_000)).toBe(1);
    expect(elapsed(at, at + 72_400)).toBe(72);
    // A server clock a little ahead of the browser's.
    expect(elapsed(at, at - 800)).toBe(0);
    expect(seconds(4)).toBe("4s");
    expect(seconds(72)).toBe("1m 12s");
  });

  it("ticks on the second", () => {
    expect(untilNextSecond(at, at)).toBe(1_000);
    expect(untilNextSecond(at, at + 250)).toBe(750);
    expect(untilNextSecond(at, at + 4_990)).toBe(10);
    expect(untilNextSecond(at, at - 300)).toBe(1_000);
  });

  it("counts from the turn's start, from a Retry's press once retried, and not at all once it stops", () => {
    const running = turn("t1", { status: "running", started_at: new Date(at).toISOString() });
    expect(clockFrom(running, null)).toBe(at);
    expect(clockFrom(running, at + 60_000)).toBe(at + 60_000);
    for (const status of ["done", "stopped", "failed", "paused", "needs_you", "interrupted", "over_allowance"] as const) expect(clockFrom({ ...running, status }, at + 60_000)).toBeNull();
  });
});
