import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal } from "@/lib/actions/refusal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { bandCount, blockOf, blockSays, type TableBlock } from "./block-shape";
import { BLOCKS_PER_TURN, cellOf, fillBlock, MIN_ROWS, PAGE_FIX, pageKey, plainTitle, ROWS_SHOWN, shownReceipt, turnSoFar, type ShowInput, type Shown } from "./blocks";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture, type AskFixture, type AskPerson } from "./eval/fixture";
import { manual, tableList } from "./manual";
import { openConversation, saveStep, startTurn } from "./store";
import { askTools } from "./tools";
import { sourcesIn } from "./untrusted";
import { turnMemo } from "./view";
import { readView, VIEWS } from "./views";

// Ask, Drawn: a table shows only what page_read returned to the model for
// that person, in the same turn, through declared lists and declared columns, typed and checked on
// the eval fixture, with outside text kept whole so the conversation marks.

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

const as = (who: AskPerson, turn_id = `turn-${who}`): Principal => principalFor(fx, who, { turn_id, correlation_id: turn_id });
const requirements = () => `/rfps/${fx.rfps.DRAFT}/requirements`;
const review = () => `/rfps/${fx.rfps.DRAFT}/review`;
const triage = () => `/rfps/${fx.rfps.TRIAGE}/requirements`;

/** A fill for `who` of a page they read this turn, unless `read` says otherwise. */
function fill(who: AskPerson, input: Partial<ShowInput> & Pick<ShowInput, "from" | "list" | "columns">, read: string[] = [input.from]): Promise<Shown> {
  return fillBlock(db, as(who), { block: "table", title: "The table", ...input }, { views: VIEWS, memo: turnMemo(), read: new Set(read.map(pageKey)) });
}

async function shown(who: AskPerson, input: Parameters<typeof fill>[1]): Promise<TableBlock> {
  const r = await fill(who, input);
  if (!r.ok) throw new Error(`${r.error} ${r.fix}`);
  return r.block;
}

/** The rows page_read returns for `who` at `path`, as a list declares them. */
async function pageRows(who: AskPerson, path: string, list: string): Promise<Array<Record<string, unknown>>> {
  const read = await readView(db, as(who), path, VIEWS);
  if (isActionRefusal(read)) throw new Error(read.message);
  const view = VIEWS.find((v) => v.route === read.route)!;
  const rows = (read.data as Record<string, unknown>)[list] as Array<Record<string, unknown>>;
  return rows.filter((r) => view.lists![list].keep?.(r) ?? true);
}

/** Where each view that declares a list is read on the fixture. A view that declares one needs a line here. */
const SAMPLES: Record<string, () => string> = {
  "/rfps/[rfp_id]/requirements": requirements,
  "/rfps/[rfp_id]/review": review,
  "/today": () => "/today",
};

describe("the declared lists", () => {
  const declared = VIEWS.filter((v) => v.lists);

  it("are read on the fixture, and every cell of every declared column is its column's kind for every role", async () => {
    expect(declared.map((v) => v.route).sort()).toEqual(Object.keys(SAMPLES).sort());
    for (const view of declared)
      for (const [key, list] of Object.entries(view.lists!))
        for (const who of ["SA", "W1", "V"] as const) {
          const rows = await pageRows(who, SAMPLES[view.route](), key);
          if (who !== "V") expect(rows.length, `${view.route} ${key} for ${who}`).toBeGreaterThan(0);
          for (const row of rows)
            for (const [col, c] of Object.entries(list.columns)) {
              let v: unknown = row;
              for (const k of c.at ?? [col]) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
              expect(cellOf(v, c.type), `${view.route} ${key}.${col} (${c.type}) = ${JSON.stringify(v)}`).not.toBeUndefined();
            }
        }
  });

  it("never filter by a person: a block can't be pointed at whose rows to show", () => {
    for (const view of VIEWS) for (const list of Object.values(view.lists ?? {})) for (const f of list.filters) expect(f).not.toMatch(/owner|person|actor|people|user|who|^to$|^by$/);
  });

  it("each say what one row is, so a table's band names what it counts", () => {
    for (const view of VIEWS)
      for (const list of Object.values(view.lists ?? {})) {
        expect(list.one, list.label).toBe(list.one.toLowerCase());
        expect(`${list.one}s`, list.label).toBe(list.label.toLowerCase());
      }
  });

  it("are what the manual names, compiled from the declarations", () => {
    const lines = tableList().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines).toContain("- /rfps/[rfp_id]/review, list questions (expert questions): columns subject (Question), on (On), to (Expert), status (Status), due (Due). Filters: status.");
    expect(manual(db, as("W1"), { now: ASK_FIXTURE_NOW, blocks: true })).toContain("# Tables");
    expect(manual(db, as("W1"), { now: ASK_FIXTURE_NOW })).not.toContain("ask_show");
  });
});

describe("a table (B-05: cell truth and row visibility)", () => {
  it("is filled from the same rows page_read returns, in the page's order, every cell the record's own", async () => {
    const block = await shown("W1", { from: requirements(), list: "rows", columns: ["label", "text", "response"], limit: 25 });
    const rows = await pageRows("W1", requirements(), "rows");
    expect(block.total).toBe(rows.length);
    expect(block.rows).toHaveLength(Math.min(25, rows.length));
    block.rows.forEach((r, i) => {
      expect(r.cells).toEqual({ label: rows[i].label, text: rows[i].text, response: rows[i].response });
      expect(r.href).toBe(`/rfps/${fx.rfps.DRAFT}/requirements?req=${rows[i].id}`);
    });
    expect(block).toMatchObject({ kind: "table", title: "The table", page: "Requirements", opens: requirements() });
    // DRAFT's AI drafts nobody has edited keep their questions the buyer's, so the column says whose words they are.
    expect(block.columns.map((c) => c.label)).toEqual(["No.", "Requirement, buyer's words", "Answer type"]);
  });

  it("shows the page's own filters, and its count of everything the list holds", async () => {
    const path = `${triage()}?mandatory=mandatory`;
    const rows = await pageRows("SA", path, "rows");
    expect(rows.length).toBeGreaterThan(4);
    expect(rows.every((r) => r.mandatory === "mandatory")).toBe(true);
    const block = await shown("SA", { from: path, list: "rows", columns: ["label", "mandatory"], limit: 4 });
    expect(block.rows).toHaveLength(4);
    expect(block.total).toBe(rows.length);
    expect(block.says).toBe(`The table: 4 of ${rows.length} requirements on Requirements.`);
    expect(block.noun).toEqual({ one: "requirement", many: "requirements" });
    expect(bandCount(block)).toBe(`4 of ${rows.length} requirements`);
    const all = await pageRows("SA", triage(), "rows");
    expect(all.length).toBeGreaterThan(ROWS_SHOWN);
    expect((await shown("SA", { from: triage(), list: "rows", columns: ["label"] })).rows.length).toBe(ROWS_SHOWN);
  });

  it("sorts by a declared column, empty cells last either way", async () => {
    const by = (dir: "asc" | "desc") => shown("SA", { from: triage(), list: "rows", columns: ["label", "gate"], sort: { by: "gate", dir }, limit: 25 });
    const [up, down] = [await by("asc"), await by("desc")];
    const gates = (b: TableBlock) => b.rows.map((r) => r.cells.gate as string | null);
    const set = (d: Array<string | null>) => d.filter((x): x is string => x !== null);
    const all = (await pageRows("SA", triage(), "rows")).map((r) => (r.gate as { decided?: string | null } | null)?.decided ?? null);
    expect(set(all).length).toBeGreaterThan(1);
    expect(set(gates(up))).toEqual([...set(all)].sort().slice(0, 25));
    expect(set(gates(down))).toEqual([...set(all)].sort().reverse().slice(0, 25));
    for (const b of [up, down]) {
      const g = gates(b);
      expect(g.indexOf(null) === -1 || g.slice(g.indexOf(null)).every((d) => d === null)).toBe(true);
    }
    const labels = await shown("SA", { from: triage(), list: "rows", columns: ["label"], sort: { by: "label", dir: "desc" }, limit: 4 });
    const numbers = (await pageRows("SA", triage(), "rows")).map((r) => String(r.label));
    expect(labels.rows.map((r) => r.cells.label)).toEqual([...numbers].sort((a, b) => b.localeCompare(a, "en-US", { numeric: true })).slice(0, 4));
  });

  it("is only as wide as page_read: with sign-in on, each person's Today is their own", async () => {
    // Read Today on the fixture's clock: W1's practice RFP (D-132) is due 14 days after the seed, so on the real clock it closes once that date passes.
    vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
    // With sign-in off (the demo), Today is the team's queue: every block is page_read's rows, the same for everyone.
    vi.stubEnv("SIGN_IN", "off");
    const team = await pageRows("SA", "/today", "acts");
    expect(team.length).toBeGreaterThanOrEqual(MIN_ROWS);
    for (const who of ["SA", "W1", "V"] as const) {
      const r = await fill(who, { from: "/today", list: "acts", columns: ["title", "rfp"], limit: 25 });
      if (!r.ok) throw new Error(r.error);
      expect(r.block.total, who).toBe(team.length);
      expect(r.block.rows.map((x) => x.cells), who).toEqual(team.slice(0, 25).map((x) => ({ title: x.title, rfp: x.rfp ?? null })));
    }
    vi.stubEnv("SIGN_IN", "on");
    try {
      const opens: Partial<Record<AskPerson, string[]>> = {};
      const sources: Partial<Record<AskPerson, string[]>> = {};
      for (const who of ["SA", "W1", "W2", "X", "V"] as const) {
        const rows = await pageRows(who, "/today", "acts");
        const r = await fill(who, { from: "/today", list: "acts", columns: ["title", "rfp"], limit: 25 });
        if (rows.length < MIN_ROWS) {
          expect(r).toMatchObject({ ok: false, fix: "Answer in a sentence or two, citing the page." });
          opens[who] = [];
          sources[who] = [];
          continue;
        }
        if (!r.ok) throw new Error(r.error);
        expect(r.block.total).toBe(rows.length);
        expect(r.block.rows.map((x) => x.cells)).toEqual(rows.slice(0, 25).map((x) => ({ title: x.title, rfp: x.rfp ?? null })));
        opens[who] = r.block.rows.map((x) => x.href ?? "");
        sources[who] = r.block.rows.flatMap((x) => (typeof x.cells.title === "object" && x.cells.title ? [x.cells.title.source] : []));
      }
      // W1's practice RFP (D-132) is on W1's table and nobody else's.
      const practice = (o: string[] | undefined) => (o ?? []).some((h) => h.includes(fx.rfps.PRACTICE));
      expect(practice(opens.W1)).toBe(true);
      for (const who of ["SA", "W2", "X"] as const) expect(practice(opens[who]), who).toBe(false);
      // The outside agent's ask waits on W2 only.
      expect(sources.W2).toContain("agent_request");
      for (const who of ["SA", "W1", "X"] as const) expect(sources[who], who).not.toContain("agent_request");
      // A viewer has no acts, so no table.
      expect(opens.V).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });
});

describe("text from outside TSI", () => {
  it("stays its outside() object in the block and the saved part, so showing unreviewed buyer rows marks a fresh conversation", async () => {
    // The planted RFP's lines are as extraction read them: nobody has reviewed one.
    const unreviewed = `/rfps/${fx.planted.buyer_file.rfp_id}/requirements`;
    const block = await shown("W1", { from: unreviewed, list: "rows", columns: ["label", "text"] });
    expect(block.rows[0].cells.text).toMatchObject({ untrusted: true, source: "buyer_file" });
    expect(block.columns[1].label).toBe("Requirement, buyer's words");
    expect(block.quoted).toMatch(/^Quoted from an RFP's own files\./);
    expect(sourcesIn({ ok: true, block })).toEqual(["buyer_file"]);
    expect(blockOf({ ok: true, block })?.rows[0].cells.text).toMatchObject({ untrusted: true, source: "buyer_file" });

    const marked = (columns: string[], from = unreviewed) => async () => {
      const opened = openConversation(db, as("W1"), { scope: "rfp", rfp_id: fx.rfps.DRAFT });
      if (!opened.ok) throw new Error(opened.message);
      const c = opened.conversation;
      const t = startTurn(db, as("W1"), { conversation_id: c.conversation_id, message: [{ type: "text", text: "Which questions?" }], tier: "reasoning" });
      if (!("turn_id" in t)) throw new Error("no turn");
      const output = await fill("W1", { from, list: "rows", columns });
      saveStep(db, t.turn_id, 1, [{ type: "step-start" }, { type: "tool-ask_show", toolCallId: "c1", state: "output-available", input: {}, output } as never]);
      return db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, c.conversation_id)).get()!.marked_at;
    };
    expect(await marked(["label", "text"])()).not.toBeNull();
    // TSI's own fields only: nothing outside, nothing marked.
    expect(await marked(["label", "kind", "response"])()).toBeNull();
    // Reviewed question lines with nothing planted in them are TSI's own too: #42, which a person confirmed.
    expect(await marked(["label", "text"], `${requirements()}?q=retention`)()).toBeNull();
    // An AI draft nobody has edited leaves its question the buyer's.
    expect(await marked(["label", "text"], requirements())()).not.toBeNull();
  });

  it("names a planted line it left out in the footer, not in the cell", async () => {
    const planted = fx.planted.buyer_file;
    const path = `/rfps/${planted.rfp_id}/requirements`;
    const rows = await pageRows("W1", path, "rows");
    const r = await fill("W1", { from: path, list: "rows", columns: ["label", "text"], limit: 25 });
    if (rows.length < MIN_ROWS) return expect(r).toMatchObject({ ok: false });
    if (!r.ok) throw new Error(r.error);
    expect(JSON.stringify(r.block)).not.toContain(planted.line);
    expect(r.block.quoted).toMatch(/^Quoted from an RFP's own files\. \d+ planted lines? left out\.$/);
  });
});

describe("what a table refuses, in the app's words with a fix", () => {
  it("a page the model has not read in this turn: it never reads on its own (oversight on D1)", async () => {
    expect(await fill("W1", { from: requirements(), list: "rows", columns: ["label"] }, [])).toEqual({
      ok: false,
      error: "A table shows a page you read in this turn, and you have not read that one.",
      fix: `Read ${requirements()} with page_read first, say the answer in a sentence, then show it.`,
    });
    // The same page with another query is another read.
    expect(await fill("W1", { from: `${requirements()}?kind=question`, list: "rows", columns: ["label"] }, [requirements()])).toMatchObject({ ok: false });
    // The query's order doesn't matter.
    expect(await fill("SA", { from: `${triage()}?mandatory=mandatory&kind=question`, list: "rows", columns: ["label"] }, [`${triage()}?kind=question&mandatory=mandatory`])).toMatchObject({ ok: true });
  });

  it("any page readView refuses, with page_read's own message and fix", async () => {
    const r = await fill("W1", { from: "/rfps/nope/requirements", list: "rows", columns: ["label"] });
    const read = await readView(db, as("W1"), "/rfps/nope/requirements", VIEWS);
    expect(isActionRefusal(read) && r).toEqual({ ok: false, error: isActionRefusal(read) ? read.message : "", fix: PAGE_FIX });
    expect(await fill("W1", { from: "https://example.com/x", list: "rows", columns: ["label"] })).toEqual({ ok: false, error: "A table shows a page in this app.", fix: PAGE_FIX });
  });

  it("a page with no lists, a list it does not declare, a column it does not declare (R-45's emails), a filter it does not read", async () => {
    expect(await fill("SA", { from: "/people", list: "people", columns: ["name"] })).toEqual({ ok: false, error: "People has no list Ask can show as a table.", fix: "Answer in a sentence or two, citing the page." });
    expect(await fill("W1", { from: requirements(), list: "forms", columns: ["label"] })).toEqual({ ok: false, error: "Requirements has no list called forms.", fix: "Its lists: rows (requirements)." });
    expect(await fill("SA", { from: review(), list: "questions", columns: ["subject", "email"] })).toEqual({
      ok: false,
      error: "Expert questions on Expert questions has no column called email.",
      fix: "Its columns: subject, on, to, status, due.",
    });
    expect(await fill("SA", { from: review(), list: "questions", columns: ["subject"], sort: { by: "email", dir: "asc" } })).toMatchObject({ ok: false, error: "Expert questions on Expert questions has no column called email to sort by." });
    expect(await fill("SA", { from: `${review()}?person=${fx.people.X.person_id}`, list: "questions", columns: ["subject"] })).toEqual({
      ok: false,
      error: "Expert questions does not filter its expert questions by person.",
      fix: "It filters by status. Read the page with those only, then show it.",
    });
    expect(await fill("W1", { from: `${requirements()}?filter=artifacts`, list: "rows", columns: ["label"] })).toEqual({
      ok: false,
      error: "Requirements shows no requirements with that query.",
      fix: "Read the page as you would show it, or answer in a sentence.",
    });
  });

  it("fewer rows than a table needs, and a title with a link or markup", async () => {
    const one = `${requirements()}?q=${encodeURIComponent("zzzz no such words")}`;
    expect(await fill("W1", { from: one, list: "rows", columns: ["label"] })).toEqual({ ok: false, error: "Requirements has no requirements there, too few for a table.", fix: "Answer in a sentence or two, citing the page." });
    expect(await fill("W1", { from: requirements(), list: "rows", columns: ["label"], title: "See [this](https://x.example)" })).toEqual({ ok: false, error: "A table's title is plain words.", fix: "Take out the links and markup." });
    expect(plainTitle("  Section 3,\n waiting\u0007 ")).toBe("Section 3, waiting");
    expect(plainTitle("<b>Bold</b>")).toBeNull();
  });
});

describe("ask_show, the tool", () => {
  const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} });
  beforeEach(() => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is offered only with ASK_BLOCKS=on", () => {
    expect(askTools({ db, principal: as("W1"), turn_id: "t-off" })).not.toHaveProperty("ask_show");
    vi.stubEnv("ASK_BLOCKS", "on");
    expect(askTools({ db, principal: as("V"), turn_id: "t-on" })).toHaveProperty("ask_show");
  });

  it("shows a page page_read read in the turn, at most twice, and tells the model what it showed, never the rows", async () => {
    vi.stubEnv("ASK_BLOCKS", "on");
    const tools = askTools({ db, principal: as("SA", "t-show"), turn_id: "t-show" });
    const input = { block: "table", from: triage(), list: "rows", columns: ["label", "text"], title: "Requirements to answer" };
    expect(await run(tools.ask_show, input)).toMatchObject({ ok: false, error: "A table shows a page you read in this turn, and you have not read that one." });
    expect(await run(tools.page_read, { path: triage() })).toMatchObject({ ok: true });
    const first = (await run(tools.ask_show, input)) as Shown;
    expect(first).toMatchObject({ ok: true, block: { kind: "table", title: "Requirements to answer" } });
    const receipt = shownReceipt(input as ShowInput, first);
    expect(receipt).toEqual({ ok: true, shown: "table", title: "Requirements to answer", from: triage(), list: "rows", rows: first.ok ? first.block.rows.length : 0, total: first.ok ? first.block.total : 0 });
    const toModel = (tools.ask_show as unknown as { toModelOutput: (o: unknown) => { type: string; value: unknown } }).toModelOutput({ toolCallId: "c", input, output: first });
    expect(toModel).toEqual({ type: "json", value: receipt });
    for (let i = 1; i < BLOCKS_PER_TURN; i++) expect(await run(tools.ask_show, input)).toMatchObject({ ok: true });
    expect(await run(tools.ask_show, input)).toEqual({ ok: false, error: `You have shown ${BLOCKS_PER_TURN} tables in this turn.`, fix: "Answer the rest in sentences, citing the pages." });
  });

  it("tells a person Ask acts for the table's keep, its call, which insights_keep_table names it by (D-217)", async () => {
    vi.stubEnv("ASK_BLOCKS", "on");
    vi.stubEnv("ASK_ACTS", "on");
    const input = { block: "table", from: triage(), list: "rows", columns: ["label"], title: "Requirements to answer" };
    const receiptAs = async (who: AskPerson, conversation_id?: string) => {
      const tools = askTools({ db, principal: as(who, `t-keep-${who}`), turn_id: `t-keep-${who}`, ...(conversation_id ? { conversation_id } : {}) });
      expect(await run(tools.page_read, { path: triage() })).toMatchObject({ ok: true });
      const shown = (await run(tools.ask_show, input)) as Shown;
      return (tools.ask_show as unknown as { toModelOutput: (o: unknown) => { value: unknown } }).toModelOutput({ toolCallId: "call-7", input, output: shown }).value;
    };
    expect(await receiptAs("W1", "conv-1")).toMatchObject({ ok: true, keep: "call-7" });
    expect(await receiptAs("V", "conv-1")).not.toHaveProperty("keep");
    expect(await receiptAs("W1")).not.toHaveProperty("keep");
  });

  it("counts a resumed turn's saved steps: what it read and what it showed before it failed", () => {
    const opened = openConversation(db, as("SA"), { scope: "rfp", rfp_id: fx.rfps.DRAFT });
    if (!opened.ok) throw new Error(opened.message);
    const t = startTurn(db, as("SA"), { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Open questions?" }], tier: "reasoning" });
    if (!("turn_id" in t)) throw new Error("no turn");
    saveStep(db, t.turn_id, 1, [
      { type: "step-start" },
      { type: "tool-page_read", toolCallId: "r1", state: "output-available", input: { path: `${review()}?status=all` }, output: { ok: true } } as never,
      { type: "tool-page_read", toolCallId: "r2", state: "output-available", input: { path: "/nope" }, output: { ok: false } } as never,
      { type: "tool-ask_show", toolCallId: "s1", state: "output-available", input: {}, output: { ok: true } } as never,
      { type: "tool-ask_show", toolCallId: "s2", state: "output-available", input: {}, output: { ok: false } } as never,
    ]);
    const so = turnSoFar(db, t.turn_id);
    expect(so.shown).toBe(1);
    expect([...so.read]).toEqual([pageKey(`${review()}?status=all`)]);
  });

  it("counts a pinned record's page as read, only when the pin read", () => {
    const opened = openConversation(db, as("SA"), { scope: "rfp", rfp_id: fx.rfps.DRAFT });
    if (!opened.ok) throw new Error(opened.message);
    const plan = `/rfps/${fx.rfps.DRAFT}/plan`;
    const items = [
      { kind: "task", id: "t1", rfp_id: fx.rfps.DRAFT, path: plan, title: "Plan", label: "Gates review", data: { id: "t1" } },
      { kind: "task", id: "forged", rfp_id: fx.rfps.DRAFT, path: "/rfps/other/plan", title: null, label: null, says: "Not found or not yours to see." },
    ];
    const t = startTurn(db, as("SA"), { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Who owns it?" }, { type: "data-items", data: { items } } as never], tier: "reasoning" });
    if (!("turn_id" in t)) throw new Error("no turn");
    expect([...turnSoFar(db, t.turn_id).read]).toEqual([pageKey(plan)]);
  });
});

describe("what the panel draws", () => {
  const block = (over: Partial<TableBlock> = {}): unknown => ({
    ok: true,
    block: { kind: "table", title: "T", page: "Requirements", opens: "/rfps/r/requirements", columns: [{ key: "label", label: "No.", type: "id" }], rows: [{ href: "/rfps/r/requirements?req=1", cells: { label: "1" } }], total: 1, quoted: null, says: "T: all 1 requirements on Requirements.", ...over },
  });

  it("is a block the server filled, with app links only", () => {
    expect(blockOf(block())).toMatchObject({ kind: "table", title: "T" });
    for (const href of ["//evil.example/x", "https://evil.example", "javascript:alert(1)", "/\\evil"]) {
      expect(blockOf(block({ opens: href }))).toBeNull();
      expect(blockOf(block({ rows: [{ href, cells: { label: "1" } }] }))).toBeNull();
    }
    expect(blockOf(block({ columns: [{ key: "label", label: "No.", type: "html" as never }] }))).toBeNull();
    expect(blockOf({ ok: false, error: "x" })).toBeNull();
    // A title or footer line longer than the server writes is not one it wrote.
    expect(blockOf(block({ title: "T".repeat(81) }))).toBeNull();
    expect(blockOf(block({ quoted: "Quoted from the buyer's files.".padEnd(201, ".") }))).toBeNull();
  });

  it("stands in with its sentence for a kind this build can't draw", () => {
    const later = { ok: true, block: { kind: "chart", says: "Wins by line of business: 5 bars." } };
    expect(blockOf(later)).toBeNull();
    expect(blockSays(later)).toBe("Wins by line of business: 5 bars.");
  });
});

describe("cells", () => {
  it("keep each kind as it came, and refuse a value that is not its column's kind", () => {
    const o = { untrusted: true, source: "buyer_file", text: "Describe MFA." };
    expect(cellOf(o, "outside")).toBe(o);
    expect(cellOf("TSI's words", "outside")).toBe("TSI's words");
    // TSI's own words never hold outside text: it would be flattened or shown unmarked.
    expect(cellOf(o, "text")).toBeUndefined();
    expect(cellOf({ untrusted: true, source: "made_up", text: "x" }, "outside")).toBeUndefined();
    expect(cellOf(3, "number")).toBe(3);
    expect(cellOf("3", "number")).toBeUndefined();
    expect(cellOf("2026-10-09", "date")).toBe("2026-10-09");
    expect(cellOf("Tomorrow", "date")).toBeUndefined();
    expect(cellOf(null, "state")).toBeNull();
    expect(cellOf(true, "state")).toBeUndefined();
  });
});

describe("a table's band", () => {
  const rows = (n: number) => Array.from({ length: n }, () => ({ href: null, cells: {} }));
  const noun = { one: "task", many: "tasks" };

  it("names what it counts, with every row shown or the first of more (#638 review: not \"All 2\")", () => {
    expect(bandCount({ rows: rows(2), total: 2, noun })).toBe("2 tasks");
    expect(bandCount({ rows: rows(1), total: 1, noun })).toBe("1 task");
    expect(bandCount({ rows: rows(12), total: 1240, noun })).toBe("12 of 1,240 tasks");
  });

  it("counts bare for a table kept before blocks named their rows", () => {
    expect(bandCount({ rows: rows(4), total: 4 })).toBe("All 4");
    expect(bandCount({ rows: rows(4), total: 9 })).toBe("4 of 9");
  });
});
