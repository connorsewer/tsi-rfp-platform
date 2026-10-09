import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { fileRequest } from "@/lib/agent/requests";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { saveProposalSettings } from "@/lib/export/proposal/build";
import { citable, citations } from "./cite";
import { askTools, fit } from "./tools";

// WO-ask step 1 item 4: reads only, errors that say how to fix the call, and results that fit.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} });

describe("Ask's tools", () => {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
  const tools = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" });

  it("are reads, plus open and one question", () => {
    expect(Object.keys(tools).sort()).toEqual(["app_search", "ask_clarify", "library_search", "page_open", "page_read", "spend_mine"]);
  });

  it("open only the app's own pages", async () => {
    expect(await run(tools.page_open, { path: "https://example.net/x" })).toMatchObject({ ok: false, fix: expect.stringContaining("starting with /") });
    // A browser reads `/\` as `//`: another site, though the path starts with one slash.
    for (const path of ["//example.net", "/\\example.net", "/\\example.net/rfps"]) expect(await run(tools.page_open, { path })).toMatchObject({ ok: false, error: "Only pages in this app can be opened." });
    expect(await run(tools.page_open, { path: "/nowhere/at/all" })).toMatchObject({ ok: false, error: "There's no page at /nowhere/at/all." });
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}/plan`, highlight: "owners" })).toEqual({ ok: true, opened: `/rfps/${rfp.rfp_id}/plan`, highlight: "owners" });
  });

  it("say how to fix a read of a page that isn't there", async () => {
    expect(await run(tools.page_read, { path: "/nowhere" })).toMatchObject({ ok: false, error: "Ask can't read /nowhere yet.", fix: expect.stringContaining("/rfps/<rfp_id>/plan") });
    expect(await run(tools.page_read, { path: `/rfps/${rfp.rfp_id}` })).toMatchObject({ ok: true, path: `/rfps/${rfp.rfp_id}` });
  });

  it("cut a long result and say how much was left out", () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ i, text: "x".repeat(200) }));
    const cut = fit({ rows }, 10_000) as { rows: unknown[] };
    expect(JSON.stringify(cut).length).toBeLessThanOrEqual(10_000);
    expect(cut.rows.at(-1)).toMatch(/^…and \d+ more, not shown$/);
  });
});

describe("a turn's page reads", () => {
  it("work out this person's acts and the proposal's fill once a turn, and the next turn reads them afresh", async () => {
    const db = openDb(":memory:");
    const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting", opportunity_owner_id: "wendy.one" }).returning().get();
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: 1, source_label: "3.1", requirement_text: "Describe your call recording.", normalized_requirement: "3.1", category: "security" }).run();
    const page = async (tools: ReturnType<typeof askTools>, path: string) => ((await run(tools.page_read, { path })) as { data: Record<string, unknown> }).data;
    const asks = async (tools: ReturnType<typeof askTools>) => ((await page(tools, "/today")).acts as Array<{ id: string }>).filter((a) => a.id.startsWith("agent_request:")).length;
    const stillToFill = async (tools: ReturnType<typeof askTools>) => (await page(tools, `/rfps/${rfp.rfp_id}/drafting/proposal`)).still_to_fill as string[];

    const turn = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t1" });
    expect(await asks(turn)).toBe(0);
    expect(await stillToFill(turn)).toContain("Buyer's contact name (letter)");

    // While the turn runs, an agent files an ask on the team's queue (sign-in is off) and a writer names the buyer's contact.
    // The turn keeps reading what it first read.
    expect(fileRequest(db, { agent_name: "scout", on_behalf_of: "nikki.parker", kind: "other", rfp_id: rfp.rfp_id, summary: "Check the pricing form.", rationale: "The buyer changed it." })).toMatchObject({ ok: true });
    expect(saveProposalSettings(db, { rfp_id: rfp.rfp_id, actor_id: "wendy.one", choices: { fields: { buyer_name: "Jane Roe" } } })).toMatchObject({ ok: true });
    expect(await asks(turn)).toBe(0);
    expect(await stillToFill(turn)).toContain("Buyer's contact name (letter)");

    const next = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t2" });
    expect(await asks(next)).toBe(1);
    expect(await stillToFill(next)).not.toContain("Buyer's contact name (letter)");
  });
});

describe("citations", () => {
  it("keep only ids and pages a tool returned", () => {
    const read = citable({ rfp_id: "0b3e4f2a-1111-4222-8333-444455556666", opens: "/rfps/0b3e4f2a-1111-4222-8333-444455556666/plan?section=3" });
    expect(citations("Due Friday [[0B3E4F2A-1111-4222-8333-444455556666]] [[/rfps/0b3e4f2a-1111-4222-8333-444455556666/plan]] [[made-up]].", read)).toEqual({
      text: "Due Friday [[0B3E4F2A-1111-4222-8333-444455556666]] [[/rfps/0b3e4f2a-1111-4222-8333-444455556666/plan]].",
      cited: ["0b3e4f2a-1111-4222-8333-444455556666", "/rfps/0b3e4f2a-1111-4222-8333-444455556666/plan"],
      dropped: ["made-up"],
    });
  });
});
