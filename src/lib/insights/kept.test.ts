import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { acceptInvite, firstSuperAdmin, invite } from "@/lib/auth/accounts";
import { fillBlock, MIN_ROWS, pageKey, type ShowInput, type Shown } from "@/lib/ask/blocks";
import { deleteConversation } from "@/lib/ask/conversations";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture, type AskFixture, type AskPerson } from "@/lib/ask/eval/fixture";
import { endTurn, openConversation, saveStep, startTurn } from "@/lib/ask/store";
import { defineView, turnMemo, type View } from "@/lib/ask/view";
import { VIEWS } from "@/lib/ask/views";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { erasePerson } from "@/lib/people/erase";
import { deleteRfp } from "@/lib/rfp/delete";
import { addedIn, addTable, myTables, removeTable, TABLES_MAX, type KeptTable } from "./kept";

// D-191: a table Ask drew, kept on its person's Insights as the question it asked and filled again
// for them, through Ask's own fill, every time Insights opens.

let db: Db;
let fx: AskFixture;

beforeAll(() => {
  db = openDb(":memory:");
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  try {
    fx = seedAskFixture(db, ASK_FIXTURE_NOW);
  } finally {
    vi.useRealTimers();
  }
});

const as = (who: AskPerson): Principal => ({ ...principalFor(fx, who), via: "button", correlation_id: `insights-tables.${who}` });
const requirements = () => `/rfps/${fx.rfps.DRAFT}/requirements`;
const said = (r: unknown) => (isActionRefusal(r) ? r.message : `not refused: ${JSON.stringify(r)}`);
const count = (table: "ai_runs" | "insight_tables") => db.get<{ n: number }>(sql`select count(*) as n from ${sql.identifier(table)}`)!.n;

type Drawn = { turn_id: string; call: string; conversation_id: string; output: Shown & { ok: true } };

/** A table Ask drew for `who` in a turn of a new conversation, saved as a turn saves it. */
async function drawn(who: AskPerson, input: Partial<ShowInput> & Pick<ShowInput, "from" | "list" | "columns">, views: readonly View[] = VIEWS): Promise<Drawn> {
  const p = as(who);
  const opened = openConversation(db, p, { scope: "across" });
  if (!opened.ok) throw new Error(opened.message);
  const t = startTurn(db, p, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Show me." }], tier: "reasoning" });
  if (!("turn_id" in t)) throw new Error("no turn");
  const full: ShowInput = { block: "table", title: "The model's own title", ...input };
  const output = await fillBlock(db, p, full, { views, memo: turnMemo(), read: new Set([pageKey(input.from)]) });
  if (!output.ok) throw new Error(output.error);
  const call = `call-${crypto.randomUUID()}`;
  saveStep(db, t.turn_id, 1, [{ type: "step-start" }, { type: "tool-page_read", toolCallId: "read-1", state: "output-available", input: { path: input.from }, output: { ok: true } } as never, { type: "tool-ask_show", toolCallId: call, state: "output-available", input: full, output } as never]);
  endTurn(db, t.turn_id, "done");
  return { turn_id: t.turn_id, call, conversation_id: opened.conversation.conversation_id, output };
}

async function added(who: AskPerson, d: Drawn, views: readonly View[] = VIEWS): Promise<string> {
  const r = await addTable(db, as(who), { turn_id: d.turn_id, call: d.call }, { views });
  if (!r.ok) throw new Error(r.message);
  return r.table_id;
}

const row = (table_id: string) => db.select().from(S.insight_tables).where(eq(S.insight_tables.table_id, table_id)).get();
const kept = (tables: KeptTable[], table_id: string) => tables.find((t) => t.table_id === table_id);

/** A page whose list a test can narrow, shorten or close to viewers. */
function testPage() {
  const page = { rows: 6, writersOnly: false };
  const view = defineView({
    route: "/test/rows",
    title: "Test page",
    read: ({ principal }) => (page.writersOnly && principal.role === "viewer" ? null : { rows: Array.from({ length: page.rows }, (_, i) => ({ label: `Row ${i + 1}` })) }),
    lists: { rows: { label: "Rows", columns: { label: { label: "Label", type: "text" } }, filters: [] } },
  });
  return { page, views: [...VIEWS, view] as readonly View[] };
}

describe("a table kept on Insights (D-191)", () => {
  it("keeps the question, never the answer, named in the app's words (H1, H2)", async () => {
    const columns = db.all<{ name: string }>(sql`select name from pragma_table_info('insight_tables')`).map((c) => c.name);
    expect(columns).toEqual(["table_id", "actor_id", "title", "block", "from_path", "list", "columns", "sort", "row_limit", "rfp_id", "created_at"]);

    const d = await drawn("W1", { from: `${requirements()}/`, list: "rows", columns: ["label", "text", "label"], sort: { by: "label", dir: "desc" }, limit: 6 });
    const id = await added("W1", d);
    const rfp = db.select({ name: S.rfp_opportunities.rfp_name }).from(S.rfp_opportunities).where(eq(S.rfp_opportunities.rfp_id, fx.rfps.DRAFT)).get()!;
    expect(row(id)).toMatchObject({
      actor_id: fx.people.W1.actor_id,
      block: "table",
      from_path: requirements(),
      list: "rows",
      columns: ["label", "text"],
      sort: { by: "label", dir: "desc" },
      row_limit: 6,
      rfp_id: fx.rfps.DRAFT,
    });
    // The page and the RFP as the app names them, cut to a title's length; never the model's title.
    expect(`Requirements, ${rfp.name}`.startsWith(row(id)!.title.replace(/…$/, ""))).toBe(true);
    expect(row(id)!.title.length).toBeLessThanOrEqual(80);
    // No cell the table drew is anywhere in the row.
    const stored = JSON.stringify(row(id));
    const cells = d.output.block.rows.flatMap((r) => Object.values(r.cells)).map((c) => (c && typeof c === "object" ? c.text : String(c ?? "")));
    for (const c of cells.filter((c) => c.length > 8)) expect(stored).not.toContain(c);
  });

  it("is filled again for its person through Ask's fill, with no model call and no spend (H4)", async () => {
    const d = await drawn("W1", { from: requirements(), list: "rows", columns: ["label", "text"] });
    const id = await added("W1", d);
    const runs = count("ai_runs");
    const t = kept(await myTables(db, as("W1")), id)!;
    if (!t.shown.ok) throw new Error(t.shown.says);
    const { title: _title, says: _says, ...block } = t.shown.block;
    const { title: _t, says: _s, ...asked } = d.output.block;
    expect(block).toEqual(asked);
    expect(t.title).toBe(row(id)!.title);
    expect(count("ai_runs")).toBe(runs);
  });

  it("is added only from the person's own drawn table, and outlives its conversation (H3)", async () => {
    const d = await drawn("W1", { from: requirements(), list: "rows", columns: ["label"] });
    expect(said(await addTable(db, as("W2"), { turn_id: d.turn_id, call: d.call }))).toBe(sentence(REFUSALS.conversation_missing()));
    expect(said(await addTable(db, as("W1"), { turn_id: "ask.nobody.1", call: d.call }))).toBe(sentence(REFUSALS.conversation_missing()));
    expect(said(await addTable(db, as("W1"), { turn_id: d.turn_id, call: "read-1" }))).toBe(sentence(REFUSALS.insight_not_table()));
    expect(said(await addTable(db, as("W1"), { turn_id: d.turn_id, call: "call-none" }))).toBe(sentence(REFUSALS.insight_not_table()));
    const id = await added("W1", d);
    expect(deleteConversation(db, as("W1"), d.conversation_id)).toEqual({ ok: true });
    expect(kept(await myTables(db, as("W1")), id)?.shown.ok).toBe(true);
  });

  it("is its person's alone: listed, said and removed for them only, a viewer's included (H6)", async () => {
    const d = await drawn("W1", { from: requirements(), list: "rows", columns: ["label"], limit: 5 });
    const id = await added("W1", d);
    for (const who of ["SA", "W2", "V"] as const) expect(kept(await myTables(db, as(who)), id), who).toBeUndefined();
    expect(said(addedIn(db, as("SA"), d.turn_id))).toBe(sentence(REFUSALS.conversation_missing()));
    expect(addedIn(db, as("W1"), d.turn_id)).toEqual({ [d.call]: id });
    expect(said(removeTable(db, as("SA"), id))).toBe(sentence(REFUSALS.insight_missing()));
    expect(row(id)).toBeDefined();
    expect(removeTable(db, as("W1"), id)).toEqual({ ok: true });
    expect(row(id)).toBeUndefined();
    expect(addedIn(db, as("W1"), d.turn_id)).toEqual({});

    const { views } = testPage();
    const v = await drawn("V", { from: "/test/rows", list: "rows", columns: ["label"] }, views);
    const mine = await added("V", v, views);
    expect(kept(await myTables(db, as("V"), { views }), mine)?.shown.ok).toBe(true);
  });

  it("returns the table already kept for the same question, and holds twelve (H7)", async () => {
    const { views } = testPage();
    const first = await drawn("W2", { from: "/test/rows", list: "rows", columns: ["label"] }, views);
    const again = await drawn("W2", { from: "/test/rows?", list: "rows", columns: ["label", "label"] }, views);
    const id = await added("W2", first, views);
    expect(await added("W2", again, views)).toBe(id);
    expect(addedIn(db, as("W2"), again.turn_id)).toEqual({ [again.call]: id });

    const before = count("insight_tables");
    for (let n = 1; n < TABLES_MAX; n++) db.insert(S.insight_tables).values({ actor_id: fx.people.W2.actor_id, title: "Rows on Test page", block: "table", from_path: "/test/rows", list: "rows", columns: ["label"], row_limit: MIN_ROWS + n }).run();
    const other = await drawn("W2", { from: "/test/rows", list: "rows", columns: ["label"], limit: 25 }, views);
    expect(said(await addTable(db, as("W2"), { turn_id: other.turn_id, call: other.call }, { views }))).toBe("That table wasn't added: Insights holds 12 of your tables. Remove one first.");
    expect(await added("W2", first, views)).toBe(id);
    expect(count("insight_tables")).toBe(before + TABLES_MAX - 1);
  });

  it("says why it can't be shown now, in the page's own words, with nothing else (H8)", async () => {
    const { page, views } = testPage();
    const id = await added("V", await drawn("V", { from: "/test/rows", list: "rows", columns: ["label"], limit: 4 }, views), views);
    const shown = async () => kept(await myTables(db, as("V"), { views }), id)!.shown;

    page.rows = 2;
    expect(await shown()).toEqual({ ok: false, says: "Can't show this now: Test page has only 2 rows there, too few for a table." });
    page.rows = 6;
    page.writersOnly = true;
    expect(await shown()).toEqual({ ok: false, says: `Can't show this now: ${sentence(REFUSALS.page_missing({ path: "/test/rows" }))}` });
    page.writersOnly = false;
    expect((await shown()).ok).toBe(true);
    // A table that emptied isn't added either.
    page.rows = 3;
    const late = await drawn("V", { from: "/test/rows", list: "rows", columns: ["label"], limit: 5 }, testPage().views);
    expect(said(await addTable(db, as("V"), { turn_id: late.turn_id, call: late.call }, { views }))).toBe("That table wasn't added: its page can't show it now. Test page has only 3 rows there, too few for a table.");
  });

  it("reads someone else's practice RFP as no page at all (H5, D-132)", async () => {
    const from = `/rfps/${fx.rfps.PRACTICE}/requirements`;
    const id = db.insert(S.insight_tables).values({ actor_id: fx.people.W2.actor_id, title: "Requirements", block: "table", from_path: from, list: "rows", columns: ["label"], rfp_id: fx.rfps.PRACTICE }).returning().get().table_id;
    expect(kept(await myTables(db, as("W2")), id)!.shown).toEqual({ ok: false, says: `Can't show this now: ${sentence(REFUSALS.page_missing({ path: from }))}` });
    const own = db.insert(S.insight_tables).values({ actor_id: fx.people.W1.actor_id, title: "Requirements", block: "table", from_path: from, list: "rows", columns: ["label"], rfp_id: fx.rfps.PRACTICE }).returning().get().table_id;
    expect(kept(await myTables(db, as("W1")), own)!.shown).not.toEqual({ ok: false, says: `Can't show this now: ${sentence(REFUSALS.page_missing({ path: from }))}` });
  });
});

describe("a kept table and the records around it (H5, H6)", () => {
  const NOW = new Date("2026-10-10T15:00:00Z");
  const table = (actor_id: string, rfp_id: string | null) => ({ actor_id, title: "Acts on Today", block: "table" as const, from_path: "/today", list: "acts", columns: ["title"], rfp_id });

  it("goes with its RFP when the RFP is deleted, and a page of no RFP stays", () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Acme", issuer_name: "Acme", lifecycle_state: "drafting" }).returning().get();
    const gone = db.insert(S.insight_tables).values(table("nikki.parker", rfp.rfp_id)).returning().get();
    const stays = db.insert(S.insight_tables).values(table("nikki.parker", null)).returning().get();
    expect(deleteRfp(db, { rfp_id: rfp.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null)).toMatchObject({ ok: true });
    expect(db.select().from(S.insight_tables).all().map((r) => r.table_id)).toEqual([stays.table_id]);
    expect(gone.table_id).not.toBe(stays.table_id);
  });

  it("goes when its person is erased, in the same change, and nobody else's does", () => {
    const db = openDb(":memory:");
    db.insert(S.people).values({ name: "Nikki Parker", email: "nikki.parker@tsico.com" }).run();
    firstSuperAdmin(db, { name: "Nikki Parker", email: "nikki.parker@tsico.com", password: "correct horse battery staple" }, NOW);
    const maya = db.insert(S.people).values({ name: "Maya Chen", email: "maya.chen@tsico.com" }).returning().get();
    const invited = invite(db, { person_id: maya.person_id, role: "viewer", actor_id: "nikki.parker" }, NOW);
    acceptInvite(db, { token: invited.token!, password: "correct horse battery staple" }, NOW);
    db.insert(S.insight_tables).values([table("maya.chen", null), table("nikki.parker", null)]).run();
    expect(erasePerson(db, { person_id: maya.person_id, actor_id: "nikki.parker", confirm: "Maya Chen" }, NOW, null)).toMatchObject({ ok: true });
    expect(db.select({ actor_id: S.insight_tables.actor_id }).from(S.insight_tables).all()).toEqual([{ actor_id: "nikki.parker" }]);
  });
});
