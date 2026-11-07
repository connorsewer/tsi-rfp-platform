import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { fileRequest } from "@/lib/agent/requests";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { saveProposalSettings } from "@/lib/export/proposal/build";
import { citable, citations } from "./cite";
import { askTools, fit, recordIdFromPaletteKey } from "./tools";

// Reads only, errors that say how to fix the call, and results that fit.

const W1: Principal = { person_id: "p-w1", actor_id: "wendy.one", role: "writer", via: "ask", correlation_id: "ask.wendy.one.t" };
const run = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<unknown> }).execute(input, { toolCallId: "c", messages: [], context: {} });

describe("Ask's tools", () => {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
  const tools = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t" });

  it("are reads, plus open and one question", () => {
    expect(Object.keys(tools).sort()).toEqual(["app_help", "app_search", "ask_clarify", "file_read", "gates_file", "library_search", "page_open", "page_read", "spend_mine", "told_buyer", "word_copy"]);
  });

  it("say where something is from the app's own help, with who can do it (D-272)", async () => {
    const found = (await run(tools.app_help, { words: "assign a writer" })) as { ok: true; found: Array<{ how: string; ways: Array<{ page: string | null; path: string; press?: string }>; who: string; not_you?: true }> };
    expect(found.found[0]).toMatchObject({ how: "How do I assign a deal owner, lead or writer?", who: "a writer or a super admin" });
    expect(found.found[0].ways).toContainEqual(expect.objectContaining({ path: "/rfps/[rfp_id]", press: "More for this RFP › Change deal owner, lead or writer" }));
    expect(found.found[0]).not.toHaveProperty("not_you");
    // A writer is told who can, rather than how.
    const view = (await run(tools.app_help, { words: "give someone a library cleanup list" })) as typeof found;
    expect(view.found[0]).toMatchObject({ how: "How do I give someone a library cleanup list?", who: "a super admin", not_you: true });
    // Nothing it knows: it says so, and names nothing.
    expect(await run(tools.app_help, { words: "teams notifications" })).toMatchObject({ ok: true, found: [] });
  });

  it("return What is new only when the person asks what is new, never for a how-to with \"new\" or \"update\" in it (D-345)", async () => {
    const news = (await run(tools.app_help, { words: "what is new in Signet" })) as { what_is_new?: Array<{ date: string }> };
    expect(news.what_is_new?.length).toBeGreaterThan(20);
    expect(news.what_is_new?.at(-1)?.date).toBe("2026-10-19");
    for (const words of ["what changed this week", "recent changes", "release notes"]) expect(await run(tools.app_help, { words }), words).toHaveProperty("what_is_new");
    for (const words of ["update the teams notifications", "add a new teams channel", "how do I see what is new", "change the zoom link"]) {
      const r = await run(tools.app_help, { words });
      expect(r, words).not.toHaveProperty("what_is_new");
    }
    // A how-to nothing covers still says so, rather than answering from the change list.
    expect(await run(tools.app_help, { words: "update the teams notifications" })).toMatchObject({ found: [], note: expect.stringMatching(/does not cover/) });
  });

  it("hand the person a Word copy's link, built here, with what it holds as of the call", async () => {
    const harbor = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor Word", issuer_name: "Harbor County", lifecycle_state: "drafting" }).returning().get();
    expect(await run(tools.word_copy, { rfp_id: harbor.rfp_id, kind: "draft" })).toMatchObject({ ok: false, error: "This RFP has no questions to put in Word yet." });
    const qs = ["Describe your MFA.", "Describe your RBAC.", "Give your fees."].map((text, ordinal) => db.insert(S.requirements).values({ rfp_id: harbor.rfp_id, ordinal, requirement_text: text, normalized_requirement: text, category: "security", kind: "question", source_label: `2.${ordinal + 1}` }).returning().get());
    db.insert(S.response_items).values({ rfp_id: harbor.rfp_id, requirement_id: qs[0].requirement_id, version: 1, response_text: "We use MFA.", status: "approved" }).run();
    db.insert(S.response_items).values({ rfp_id: harbor.rfp_id, requirement_id: qs[1].requirement_id, version: 1, response_text: "By role.", status: "drafted" }).run();

    expect(await run(tools.word_copy, { rfp_id: harbor.rfp_id, kind: "draft" })).toEqual({
      ok: true,
      word_copy: { href: `/rfps/${harbor.rfp_id}/export/word`, label: "Word copy of the draft", holds: "All 3 questions, 2 with an answer, each as it stands now, in boxes to edit and upload back." },
    });
    expect(await run(tools.word_copy, { rfp_id: harbor.rfp_id, kind: "approved" })).toMatchObject({ ok: true, word_copy: { href: `/rfps/${harbor.rfp_id}/export/word?copy=approved`, holds: expect.stringMatching(/^The 1 approved answer of 3,/) } });
    expect(await run(tools.word_copy, { rfp_id: harbor.rfp_id, kind: "proposal" })).toMatchObject({ ok: true, word_copy: { href: `/rfps/${harbor.rfp_id}/drafting/proposal/file`, label: "Branded proposal in Word" } });
    // The count is read at the call: a later draft is in the next one.
    db.insert(S.response_items).values({ rfp_id: harbor.rfp_id, requirement_id: qs[2].requirement_id, version: 1, response_text: "Fees vary.", status: "drafted" }).run();
    expect(await run(tools.word_copy, { rfp_id: harbor.rfp_id, kind: "draft" })).toMatchObject({ word_copy: { holds: expect.stringMatching(/^All 3 questions, 3 with an answer/) } });

    // Nothing is written: no event, no file, no job.
    expect(db.select().from(S.workflow_events).all().filter((e) => e.rfp_id === harbor.rfp_id)).toEqual([]);
    expect(await run(tools.word_copy, { rfp_id: "nope", kind: "draft" })).toMatchObject({ ok: false, error: "There is no RFP with that id." });
    const triage = db.insert(S.rfp_opportunities).values({ rfp_name: "Early", issuer_name: "Harbor County", lifecycle_state: "package_ready" }).returning().get();
    expect(await run(tools.word_copy, { rfp_id: triage.rfp_id, kind: "proposal" })).toMatchObject({ ok: false, error: "The proposal opens once the tier and plan are confirmed on Plan & assign." });
    // D-225: a super admin is handed it anyway, as a draft.
    const admin = askTools({ db, principal: { ...W1, role: "super_admin" }, turn_id: "ask.wendy.one.t" });
    expect(await run(admin.word_copy, { rfp_id: triage.rfp_id, kind: "proposal" })).toMatchObject({ ok: true, word_copy: { href: `/rfps/${triage.rfp_id}/drafting/proposal/file`, label: "Branded proposal in Word, as a draft", holds: expect.stringContaining("marked DRAFT on every page") } });
    // An RFP whose page this person can't read gets no link.
    const hidden = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t", views: [{ route: "/rfps/[rfp_id]", title: "RFP", read: () => null }] });
    expect(await run(hidden.word_copy, { rfp_id: harbor.rfp_id, kind: "draft" })).toMatchObject({ ok: false, error: "There is no RFP with that id." });
    // A viewer reads every answer on the Draft page but takes no Word copy, as the routes hold it.
    expect(askTools({ db, principal: { ...W1, role: "viewer" }, turn_id: "ask.wendy.one.t" })).not.toHaveProperty("word_copy");
    expect(askTools({ db, principal: { ...W1, role: "super_admin" }, turn_id: "ask.wendy.one.t" })).toHaveProperty("word_copy");
  });

  it("read a package file's lines, marked as the buyer's, in parts, each line citable", async () => {
    const file = db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "addendum", original_filename: "Addendum 2.pdf", normalized_display_name: "Addendum 2", captured_by: "wendy.one", storage_reference: "x", text_extracted_at: "2026-10-01T00:00:00Z" }).returning().get();
    const lines = ["Questions now close on October 9.", "x".repeat(7_000), "y".repeat(7_000), "The last line."];
    lines.forEach((text, ordinal) => db.insert(S.document_chunks).values({ package_item_id: file.package_item_id, rfp_id: rfp.rfp_id, ordinal, locator_type: "paragraph", locator_value: String(ordinal + 1), text, char_count: text.length }).run());

    const first = (await run(tools.file_read, { file_id: file.package_item_id })) as { ok: true; file: { name: unknown }; lines: Array<{ id: string; line: number; at: string; text: unknown }>; next_from: number | null };
    expect(first.file.name).toEqual({ untrusted: true, source: "buyer_file", text: "Addendum 2.pdf" });
    expect(first.lines.map((l) => [l.line, l.at])).toEqual([[1, "paragraph 1"], [2, "paragraph 2"]]);
    expect(first.lines[0].text).toEqual({ untrusted: true, source: "buyer_file", text: "Questions now close on October 9." });
    expect(first.next_from).toBe(3);
    expect(citable(first).has(first.lines[0].id)).toBe(true);

    const rest = (await run(tools.file_read, { file_id: file.package_item_id, from: 3 })) as { lines: Array<{ line: number }>; next_from: number | null };
    expect(rest.lines.map((l) => l.line)).toEqual([3, 4]);
    expect(rest.next_from).toBeNull();

    expect(await run(tools.file_read, { file_id: "nope" })).toMatchObject({ ok: false, fix: expect.stringContaining("/package") });
    expect(await run(tools.file_read, { file_id: file.package_item_id, from: 9 })).toMatchObject({ ok: false, error: "The file ends before line 9." });
    const unread = db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "addendum", normalized_display_name: "Addendum 3", captured_by: "wendy.one", storage_reference: "y" }).returning().get();
    expect(await run(tools.file_read, { file_id: unread.package_item_id })).toMatchObject({ ok: false, error: "The app has not read this file's text yet." });

    // A line longer than one read comes cut, and says so, rather than reading on past its tail.
    const dense = db.insert(S.package_items).values({ rfp_id: rfp.rfp_id, source_type: "addendum", original_filename: "Rates.xlsx", normalized_display_name: "Rates", captured_by: "wendy.one", storage_reference: "z", text_extracted_at: "2026-10-01T00:00:00Z" }).returning().get();
    for (const [ordinal, text] of ["r".repeat(13_000), "The next line."].entries()) db.insert(S.document_chunks).values({ package_item_id: dense.package_item_id, rfp_id: rfp.rfp_id, ordinal, locator_type: "page", locator_value: String(ordinal + 1), text, char_count: text.length }).run();
    const cut = (await run(tools.file_read, { file_id: dense.package_item_id })) as { lines: Array<{ line: number; text: { text: string }; cut?: string }>; next_from: number | null };
    expect(cut.lines).toHaveLength(1);
    expect(cut.lines[0].text.text).toHaveLength(12_001);
    expect(cut.lines[0].cut).toBe("Only the first 12,000 of its 13,000 characters. Tell the person the rest is in the file itself.");
    expect(cut.next_from).toBe(2);

    // A file the RFP's Files and checks page doesn't list for this person is one Signet can't read either.
    const hidden = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t", views: [{ route: "/rfps/[rfp_id]/package", title: "Files and checks", read: () => ({ files: [] }) }] });
    expect(await run(hidden.file_read, { file_id: file.package_item_id })).toMatchObject({ ok: false, error: "There is no file with that id." });
  });

  it("open only the app's own pages", async () => {
    expect(await run(tools.page_open, { path: "https://example.net/x" })).toMatchObject({ ok: false, fix: expect.stringContaining("starting with /") });
    // A browser reads `/\` as `//`: another site, though the path starts with one slash.
    for (const path of ["//example.net", "/\\example.net", "/\\example.net/rfps"]) expect(await run(tools.page_open, { path })).toMatchObject({ ok: false, error: "Only pages in this app can be opened." });
    expect(await run(tools.page_open, { path: "/nowhere/at/all" })).toMatchObject({ ok: false, error: "There is no page at /nowhere/at/all." });
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}/plan`, row: "task-1" })).toEqual({ ok: true, path: `/rfps/${rfp.rfp_id}/plan`, page: "Plan & assign", row: "task-1", card: null, rfp: "Harbor" });
    // D-330: a card by its title, when no row fits.
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}/plan`, card: " Set the support tier " })).toEqual({ ok: true, path: `/rfps/${rfp.rfp_id}/plan`, page: "Plan & assign", row: null, card: "Set the support tier", rfp: "Harbor" });
    // A fixed segment wins, as Next routes it: the title is the page's own.
    expect(await run(tools.page_open, { path: "/today?view=waiting" })).toMatchObject({ ok: true, path: "/today?view=waiting", page: expect.any(String) });
    // D-272: The RFP is the panel the header opens, so its button opens the panel on the RFP's stage.
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}` })).toEqual({ ok: true, path: `/rfps/${rfp.rfp_id}?rfp=1`, page: "The RFP", row: null, card: null, rfp: "Harbor" });
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}?rfp=1` })).toMatchObject({ path: `/rfps/${rfp.rfp_id}?rfp=1` });
    // D-330: the panel's `rfp=1` goes ahead of a `#`, which stays last.
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}#stage-h` })).toMatchObject({ path: `/rfps/${rfp.rfp_id}?rfp=1#stage-h` });
    expect(await run(tools.page_open, { path: `/rfps/${rfp.rfp_id}?x=1#stage-h` })).toMatchObject({ path: `/rfps/${rfp.rfp_id}?x=1&rfp=1#stage-h` });
    // D-132: someone else's practice RFP's name never shows, as an id that was never there (practice.test.ts).
    const practice = db.insert(S.rfp_opportunities).values({ rfp_name: "Practice", issuer_name: "Practice County", lifecycle_state: "drafting" }).returning().get();
    db.insert(S.practice_rfps).values({ rfp_id: practice.rfp_id, actor_id: "someone.else" }).run();
    expect(await run(tools.page_open, { path: `/rfps/${practice.rfp_id}/plan` })).not.toHaveProperty("rfp");
    expect(await run(tools.page_open, { path: "/today" })).not.toHaveProperty("rfp");
  });

  it("say how to fix a read of a page that is not there", async () => {
    expect(await run(tools.page_read, { path: "/nowhere" })).toMatchObject({ ok: false, error: "Signet cannot read /nowhere yet.", fix: expect.stringContaining("/rfps/<rfp_id>/plan") });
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
    expect(await stillToFill(turn)).toContain("Cover title");

    // While the turn runs, an agent files an ask on the team's queue (sign-in is off) and a writer gives the cover title.
    // The turn keeps reading what it first read.
    expect(fileRequest(db, { agent_name: "scout", on_behalf_of: "nikki.parker", kind: "other", rfp_id: rfp.rfp_id, summary: "Check the pricing form.", rationale: "The buyer changed it." })).toMatchObject({ ok: true });
    expect(saveProposalSettings(db, { rfp_id: rfp.rfp_id, actor_id: "wendy.one", choices: { fields: { response_title: "Harbor's recovery plan" } } })).toMatchObject({ ok: true });
    expect(await asks(turn)).toBe(0);
    expect(await stillToFill(turn)).toContain("Cover title");

    const next = askTools({ db, principal: W1, turn_id: "ask.wendy.one.t2" });
    expect(await asks(next)).toBe(1);
    expect(await stillToFill(next)).not.toContain("Cover title");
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

describe("recordIdFromPaletteKey", () => {
  it("cites the record's own id, not the palette's key for its row", () => {
    expect(recordIdFromPaletteKey("req:r_1")).toBe("r_1");
    expect(recordIdFromPaletteKey("lib:c:2")).toBe("c:2");
    expect(recordIdFromPaletteKey("rfp_9")).toBe("rfp_9");
  });
});
