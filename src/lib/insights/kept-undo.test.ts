import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionContext, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { REGISTRY } from "@/lib/actions/registry";
import { fillBlock, pageKey, type ShowInput } from "@/lib/ask/blocks";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture, type AskFixture, type AskPerson } from "@/lib/ask/eval/fixture";
import { endTurn, openConversation, saveStep, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { reverserOf } from "@/lib/actions/reversers";
import { turnMemo } from "@/lib/ask/view";
import { readView, VIEWS } from "@/lib/ask/views";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { removeTable } from "./kept";

// D-217: keeping one of Ask's tables on Insights and taking one off are acts, each writing one event on
// the person's own record, which Undo this turn reverses: the table comes off, or goes back as it was.

let db: Db;
let fx: AskFixture;
/** The tables the fixture keeps (W1's one), left out of what each test counts. */
let seeded: Set<string>;

beforeAll(() => {
  db = openDb(":memory:");
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  try {
    fx = seedAskFixture(db, ASK_FIXTURE_NOW);
  } finally {
    vi.useRealTimers();
  }
  seeded = new Set(db.select({ id: S.insight_tables.table_id }).from(S.insight_tables).all().map((r) => r.id));
});

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
  vi.stubEnv("ASK_BLOCKS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const KEEP = REGISTRY.insights_keep_table as unknown as ActionDef;
const REMOVE = REGISTRY.insights_remove_table as unknown as ActionDef;

const atButton = (who: AskPerson): Principal => ({ ...principalFor(fx, who), via: "button", correlation_id: `undo.${who}` });
const requirements = () => `/rfps/${fx.rfps.DRAFT}/requirements`;
const said = (r: unknown) => (isActionRefusal(r) ? r.message : `not refused: ${JSON.stringify(r)}`);
const events = () => db.select().from(S.workflow_events).all();
const kept = (who: AskPerson) =>
  db
    .select()
    .from(S.insight_tables)
    .where(eq(S.insight_tables.actor_id, fx.people[who].actor_id))
    .all()
    .filter((r) => !seeded.has(r.table_id));

/** A turn of `who`'s in which Ask drew a table of Requirements, and the principal Ask acts as in it. */
async function turn(who: AskPerson, columns: string[] = ["label", "text"]): Promise<{ turn_id: string; call: string; asAsk: Principal }> {
  const p: Principal = { ...principalFor(fx, who), via: "ask", correlation_id: `ask.${who}` };
  const opened = openConversation(db, p, { scope: "across" });
  if (!opened.ok) throw new Error(opened.message);
  const t = startTurn(db, p, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Show me the requirements and keep them on my Insights." }], tier: "reasoning" });
  if (!("turn_id" in t)) throw new Error("no turn");
  const input: ShowInput = { block: "table", title: "Requirements", from: requirements(), list: "rows", columns };
  const output = await fillBlock(db, p, input, { views: VIEWS, memo: turnMemo(), read: new Set([pageKey(input.from)]) });
  if (!output.ok) throw new Error(output.error);
  const call = `call-${crypto.randomUUID()}`;
  saveStep(db, t.turn_id, 1, [{ type: "step-start" }, { type: "tool-ask_show", toolCallId: call, state: "output-available", input, output } as never]);
  endTurn(db, t.turn_id, "done");
  return { turn_id: t.turn_id, call, asAsk: { ...p, correlation_id: t.turn_id, turn_id: t.turn_id } };
}

const preview = (def: ActionDef, principal: Principal, input: unknown) => def.preview!(def.input.parse(input), { db, principal } as ActionContext);

describe("keeping a table on Insights, as an act (D-217)", () => {
  it("names the table by its keep alone, says what it will keep, and keeps it with one event of the person's own", async () => {
    const t = await turn("W1");
    expect(await preview(KEEP, t.asAsk, { call: t.call })).toMatchObject({ says: expect.stringMatching(/^Keep Requirements, .+ on your Insights$/) });
    const before = events().length;
    expect(await runAction(KEEP, t.asAsk, { call: t.call }, { db })).toMatchObject({ ok: true, message: expect.stringMatching(/ is on your Insights, under Mine\.$/) });
    const [row] = kept("W1");
    const wrote = events().slice(before);
    expect(wrote).toHaveLength(1);
    expect(wrote[0]).toMatchObject({ event_type: "insight_table.kept", rfp_id: null, actor_id: fx.people.W1.actor_id, related_object_type: "insight_table", related_object_id: row.table_id });
    expect(wrote[0].metadata).toMatchObject({ via: "ask", turn_id: t.turn_id, table_id: row.table_id, title: row.title, from_path: requirements() });
    // The same table again is said, not kept twice.
    expect(said(await preview(KEEP, t.asAsk, { call: t.call }))).toBe(sentence(REFUSALS.insight_kept({ title: row.title })));
    expect(said(await runAction(KEEP, t.asAsk, { call: t.call }, { db }))).toBe(sentence(REFUSALS.insight_kept({ title: row.title })));
    expect(kept("W1")).toHaveLength(1);
    expect(events()).toHaveLength(before + 1);
    expect(removeTable(db, atButton("W1"), row.table_id)).toMatchObject({ ok: true });
  });

  it("keeps only a table Signet drew in the person's own conversation", async () => {
    const t = await turn("W1");
    const w2: Principal = { ...t.asAsk, ...principalFor(fx, "W2") };
    for (const r of [await preview(KEEP, w2, { call: t.call }), await runAction(KEEP, w2, { call: t.call }, { db })]) expect(said(r)).toBe(sentence(REFUSALS.conversation_missing()));
    expect(said(await runAction(KEEP, t.asAsk, { call: "call-none" }, { db }))).toBe(sentence(REFUSALS.conversation_missing()));
    expect(kept("W2")).toEqual([]);
    expect(kept("W1")).toEqual([]);
    // A viewer has no acts.
    expect(await runAction(KEEP, { ...t.asAsk, ...principalFor(fx, "V") }, { call: t.call }, { db })).toMatchObject({ ok: false });
  });

  it("is taken back by Undo this turn: the table comes off, and the record only grows", async () => {
    const t = await turn("W1");
    expect(await runAction(KEEP, t.asAsk, { call: t.call }, { db })).toMatchObject({ ok: true });
    const [row] = kept("W1");
    const log = events();
    vi.stubEnv("ASK_ACTS", "");
    expect(undoTurn(db, atButton("W1"), t.turn_id)).toMatchObject({ ok: true, reversed: [`Kept “${row.title}” on your Insights`], kept: [] });
    expect(kept("W1")).toEqual([]);
    const after = events();
    expect(after.slice(0, log.length)).toEqual(log);
    const [reversal] = after.slice(log.length);
    expect(reversal).toMatchObject({ event_type: "insight_table.removed", reason: "Undo this turn in Ask put this back.", actor_id: fx.people.W1.actor_id, related_object_id: row.table_id });
    expect(reversal.metadata).toMatchObject({ via: "ask", undoes_turn: t.turn_id, reverses_type: "insight_table.kept", reverses: log.at(-1)!.event_id });
    expect(reversal.metadata.turn_id).toBeUndefined();
  });

  it("leaves a table the person took off since as it is", async () => {
    const t = await turn("W1");
    expect(await runAction(KEEP, t.asAsk, { call: t.call }, { db })).toMatchObject({ ok: true });
    expect(removeTable(db, atButton("W1"), kept("W1")[0].table_id)).toMatchObject({ ok: true });
    expect(undoTurn(db, atButton("W1"), t.turn_id)).toMatchObject({ ok: false, kept: [{ why: "That table is already off your Insights." }] });
  });
});

describe("taking a table off Insights, as an act (D-217)", () => {
  it("takes off only the person's own, and Undo this turn puts the same table back", async () => {
    const t = await turn("W2", ["label"]);
    expect(await runAction(KEEP, t.asAsk, { call: t.call }, { db })).toMatchObject({ ok: true });
    const [row] = kept("W2");
    const other = await turn("W1");
    for (const r of [await preview(REMOVE, other.asAsk, { table_id: row.table_id }), await runAction(REMOVE, other.asAsk, { table_id: row.table_id }, { db })]) expect(said(r)).toBe(sentence(REFUSALS.insight_missing()));

    const off = await turn("W2", ["label"]);
    expect(await preview(REMOVE, off.asAsk, { table_id: row.table_id })).toMatchObject({ says: `Take ${row.title} off your Insights` });
    const log = events();
    expect(await runAction(REMOVE, off.asAsk, { table_id: row.table_id }, { db })).toMatchObject({ ok: true, message: `${row.title} is off your Insights.` });
    expect(kept("W2")).toEqual([]);
    const [wrote] = events().slice(log.length);
    expect(wrote).toMatchObject({ event_type: "insight_table.removed", rfp_id: null, related_object_id: row.table_id });
    expect(reverserOf(wrote)).toBeDefined();

    expect(undoTurn(db, atButton("W2"), off.turn_id)).toMatchObject({ ok: true, reversed: [`Took “${row.title}” off your Insights`], kept: [] });
    expect(kept("W2")).toEqual([row]);
    // Ask reads it on Insights, Mine, by the same id.
    const mine = await readView(db, off.asAsk, "/insights?view=mine", VIEWS, turnMemo());
    expect(isActionRefusal(mine) ? mine.message : mine.data).toMatchObject({ view: "mine", tables: [{ table_id: row.table_id, title: row.title, from: row.from_path, list: "rows" }] });
  });

  it("puts a table back only while Insights has room", async () => {
    const t = await turn("SA", ["label"]);
    expect(await runAction(KEEP, t.asAsk, { call: t.call }, { db })).toMatchObject({ ok: true });
    const [row] = kept("SA");
    const off = await turn("SA", ["label"]);
    expect(await runAction(REMOVE, off.asAsk, { table_id: row.table_id }, { db })).toMatchObject({ ok: true });
    db.insert(S.insight_tables)
      .values(Array.from({ length: 12 }, (_, n) => ({ actor_id: fx.people.SA.actor_id, title: "Acts on Today", block: "table" as const, from_path: "/today", list: "acts", columns: ["title"], row_limit: 5 + n })))
      .run();
    expect(undoTurn(db, atButton("SA"), off.turn_id)).toMatchObject({ ok: false, kept: [{ why: "Insights already holds 12 of your tables. Remove one, then add this one again." }] });
    expect(kept("SA").map((r) => r.table_id)).not.toContain(row.table_id);
  });
});
