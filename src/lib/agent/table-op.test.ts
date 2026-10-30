import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { fillRead } from "@/lib/ask/blocks";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture, type AskFixture, type AskPerson } from "@/lib/ask/eval/fixture";
import { readView } from "@/lib/ask/views";
import { openDb, type Db } from "@/lib/domain/db";
import { accounts, rfp_opportunities } from "@/lib/domain/schema";
import { buildMcpServer } from "./mcp-server";
import type { AgentIdentity } from "./ops";
import { opsFor, runOp } from "./registry";
import { agentReader, markedForAgent, TABLE_VIEWS } from "./table-op";
import { TABLE_MIME, TABLE_RESOURCE } from "./table-view";

// D-192: show_table, Ask's table for a person's agent, and the MCP Apps view a host draws it with.

let db: Db;
let fx: AskFixture;
const gateway = {} as AiGateway;

beforeAll(() => {
  db = openDb(":memory:");
  vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
  try {
    fx = seedAskFixture(db, ASK_FIXTURE_NOW);
  } finally {
    vi.useRealTimers();
  }
});
beforeEach(() => {
  for (const [key, value] of [["ASK", "on"], ["CSP", "enforce"], ["ASK_BLOCKS", "on"], ["SIGN_IN", "on"], ["APP_URL", "https://rfx.example"]]) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

const agentFor = (who: AskPerson): AgentIdentity => ({ name: `probe-${who.toLowerCase()}`, actor_id: `agent.probe-${who.toLowerCase()}`, on_behalf_of: fx.people[who].actor_id, lanes: new Set(["read"]), daily_cap_usd: 0 });
const show = (who: AskPerson, args: Record<string, unknown>) => runOp({ db, gateway, agent: agentFor(who) }, "show_table", args) as Promise<Record<string, unknown>>;
const requirements = (rfp: keyof AskFixture["rfps"] = "DRAFT") => `/rfps/${fx.rfps[rfp]}/requirements`;
const ROWS = { page: "", list: "rows", columns: ["label", "text", "response"] };

/** What Ask's own fill draws for `p` from the same page, titled by its list and page as the op titles it. */
async function asAsk(p: Principal, page: string) {
  const read = await readView(db, p, page, TABLE_VIEWS);
  if (!read.ok) throw new Error("unread");
  const shown = fillRead({ ...read, rfp: undefined }, { from: page, list: "rows", columns: ROWS.columns }, { views: TABLE_VIEWS, opens: page });
  if (!shown.ok) throw new Error(shown.error);
  return markedForAgent(shown.block);
}

describe("show_table", () => {
  it("fills as Ask fills, for the key's person, titled in the app's words alone", async () => {
    const block = await show("W2", { ...ROWS, page: requirements() });
    expect(block).toMatchObject({ kind: "table", title: "Requirements", opens: requirements() });
    expect(block).toEqual(await asAsk({ ...principalFor(fx, "W2"), actor_id: agentFor("W2").actor_id, via: "mcp" }, requirements()));
    // D-122: the RFP's name is someone's free text, so it isn't in the title or the sentence an agent is handed bare,
    // and every line in a column of outside words is marked, a line a person reviewed included.
    const name = db.select({ name: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, fx.rfps.DRAFT)).get()!.name;
    const { title, says, rows } = block as { title: string; says: string; rows: Array<{ cells: Record<string, unknown> }> };
    expect(`${title} ${says}`).not.toContain(name);
    for (const r of rows) expect(r.cells.text).toMatchObject({ untrusted: true, source: "buyer_file", text: expect.any(String) });
  });

  it("reads as the person's own role capped at writer: a super admin's key as a writer, a viewer's as a viewer, no account's not at all while sign-in is on", () => {
    const role = (who: AskPerson) => agentReader(db, agentFor(who), "c")?.role;
    expect([role("SA"), role("W1"), role("V")]).toEqual(["writer", "writer", "viewer"]);
    expect(agentReader(db, agentFor("W2"), "c")).toMatchObject({ actor_id: "agent.probe-w2", on_behalf_of: fx.people.W2.actor_id, person_id: fx.people.W2.person_id, via: "mcp" });
    const nobody = { ...agentFor("W2"), on_behalf_of: "no.account" };
    expect(agentReader(db, nobody, "c")).toBeNull();
    vi.stubEnv("SIGN_IN", "off");
    expect(agentReader(db, nobody, "c")?.role).toBe("writer");
  });

  it("gives a super admin's key what a writer reads, and a viewer's key what a viewer reads", async () => {
    expect(await show("SA", { ...ROWS, page: requirements() })).toEqual(await asAsk({ ...principalFor(fx, "W2"), via: "mcp" }, requirements()));
    expect(await show("V", { ...ROWS, page: requirements() })).toEqual(await asAsk({ ...principalFor(fx, "V"), via: "mcp" }, requirements()));
  });

  it("refuses a turned-off person's key, and while sign-in is on a key whose person has no account", async () => {
    db.update(accounts).set({ turned_off_at: "2026-10-01T00:00:00Z" }).where(eq(accounts.actor_id, fx.people.X.actor_id)).run();
    expect(await show("X", { ...ROWS, page: requirements() })).toEqual({ error: `${fx.people.X.actor_id} is turned off or has no account, so agent probe-x reads nothing as them.` });
    const nobody = { ...agentFor("W2"), name: "probe-nobody", on_behalf_of: "no.account" };
    expect(await runOp({ db, gateway, agent: nobody }, "show_table", { ...ROWS, page: requirements() })).toEqual({ error: "no.account is turned off or has no account, so agent probe-nobody reads nothing as them." });
  });

  it("never shows a practice RFP, its own person's included, refused before reading and again by the read", async () => {
    const practice = fx.rfps.PRACTICE;
    for (const who of ["W1", "W2", "SA"] as const) expect(await show(who, { ...ROWS, page: requirements("PRACTICE") }), who).toEqual({ error: `No RFP ${practice}.` });
    // The second layer: the read itself hides it from the agent's actor, its person's own practice RFP included (D-132).
    expect(await readView(db, agentReader(db, agentFor("W1"), "c")!, requirements("PRACTICE"), TABLE_VIEWS)).toMatchObject({ ok: false, message: `There is no such page: ${requirements("PRACTICE")}.` });
  });

  it("shows only an RFP's lists, refused before reading, and takes only a list's own filters", async () => {
    for (const page of ["/today", `/rfps/${fx.rfps.DRAFT}/plan`, "https://evil.example/rfps/x/requirements", "//evil.example/x"])
      expect(String((await show("W2", { ...ROWS, page })).error), page).toMatch(/^(show_table shows only these pages|A page is a path in this app)/);
    expect(await show("W2", { ...ROWS, page: `${requirements()}?person=${fx.people.W1.actor_id}` })).toMatchObject({ error: expect.stringContaining("does not filter") });
    expect(await show("W2", { ...ROWS, page: requirements(), list: "headings" })).toMatchObject({ error: expect.stringContaining("no list called headings") });
  });

  it("keeps outside words labelled untrusted, as every agent read does", async () => {
    const block = (await show("W2", { ...ROWS, page: requirements("PLANTED") })) as { rows: Array<{ cells: Record<string, unknown> }> };
    const texts = block.rows.map((r) => r.cells.text);
    expect(texts.length).toBeGreaterThan(0);
    for (const t of texts) expect(t).toMatchObject({ untrusted: true, text: expect.any(String) });
  });

  it("is served only while Ask's tables are on, listed and called alike", async () => {
    expect(opsFor(agentFor("W2")).map((o) => o.name)).toContain("show_table");
    vi.stubEnv("ASK_BLOCKS", "");
    expect(opsFor(agentFor("W2")).map((o) => o.name)).not.toContain("show_table");
    await expect(show("W2", { ...ROWS, page: requirements() })).rejects.toThrow("No operation named show_table");
  });
});

/** The server as a client sees it, over the SDK's in-memory pair: the hosted endpoint and the stdio script build the same one. */
async function connected(who: AskPerson) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildMcpServer({ db, gateway, agent: agentFor(who) }).connect(a);
  const client = new Client({ name: "probe", version: "1.0.0" });
  await client.connect(b);
  return client;
}

describe("the MCP server, with show_table", () => {
  it("names the view on show_table alone, and serves it as an MCP App with no network", async () => {
    const client = await connected("W2");
    const { tools } = await client.listTools();
    expect(tools.filter((t) => t._meta).map((t) => [t.name, t._meta])).toEqual([["show_table", { ui: { resourceUri: TABLE_RESOURCE } }]]);
    expect((await client.listResources()).resources.map((r) => [r.uri, r.mimeType])).toEqual([[TABLE_RESOURCE, TABLE_MIME]]);
    const { contents } = await client.readResource({ uri: TABLE_RESOURCE });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri: TABLE_RESOURCE, mimeType: TABLE_MIME, _meta: { ui: { csp: {}, prefersBorder: true } } });
    expect(contents[0]).toMatchObject({ text: expect.stringContaining(`"https://rfx.example"`) });
  });

  it("hands the view the block as structuredContent, exactly what its text holds; a refusal is text alone", async () => {
    const client = await connected("W2");
    const drawn = await client.callTool({ name: "show_table", arguments: { ...ROWS, page: requirements() } });
    const text = (drawn.content as Array<{ text: string }>)[0].text;
    expect(drawn.structuredContent).toEqual(JSON.parse(text));
    expect(Object.keys(drawn.structuredContent as object).sort()).toEqual(["columns", "kind", "noun", "opens", "page", "quoted", "rows", "says", "title", "total"]);
    const refused = await client.callTool({ name: "show_table", arguments: { ...ROWS, page: "/today" } });
    expect(refused.structuredContent).toBeUndefined();
    expect(JSON.parse((refused.content as Array<{ text: string }>)[0].text)).toMatchObject({ error: expect.stringContaining("show_table shows only these pages") });
  });

  it("lists neither the op nor the view while Ask's tables are off, and reads no view", async () => {
    vi.stubEnv("ASK_BLOCKS", "");
    const client = await connected("W2");
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("show_table");
    await expect(client.readResource({ uri: TABLE_RESOURCE })).rejects.toThrow();
  });
});
