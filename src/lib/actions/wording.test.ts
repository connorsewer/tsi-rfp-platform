import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { toolsFor } from "@/lib/ask/acts";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { cardViews, mintCard, press } from "./cards";
import { defineAction, type ActionDef } from "./define";
import { appendEvent } from "./events";
import type { Principal } from "./principal";
import { REGISTRY } from "./registry";
import { MESSAGE, resolveSource } from "./wording";

/**
 * WO-ask step 3 (2c, review H2): the always-human card for words that are the record. Ask's wording goes on the card only
 * beside the words it came from, read from the record when the card is made and again when it is pressed; the person may
 * change it, and what they pressed names the card, its source and what they changed.
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
  ran = [];
});
afterEach(() => vi.unstubAllEnvs());

const TURN = "turn-2c";
const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: TURN, turn_id: TURN };
const maker: Principal = { ...joanna, via: "button", correlation_id: "press-1", turn_id: undefined };

let ran: Array<Record<string, unknown>> = [];

/** An act whose words are the record, with where they come from the person's to say. */
const record = defineAction({
  name: "test_record_words",
  title: "Record the words",
  describe: "Records words someone said onto the RFP.",
  class: "confirm",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1), words: z.string(), where: z.string() }),
  person: [{ name: "where", label: "Where it comes from", kind: "line", required: true, fromSource: true }],
  wording: [{ name: "words", label: "The words" }],
  rfp: (i) => i.rfp_id,
  preview: (i) => ({ says: "Record the words on the RFP", shows: {}, versions: { [`rfp_opportunities:${i.rfp_id}`]: 1 } }),
  run: (i, { db, principal }) => {
    ran.push(i);
    appendEvent(db, principal, { event_type: "rfp.details_edited", rfp_id: i.rfp_id, related_object_type: "rfp", related_object_id: i.rfp_id, metadata: {} });
    return { ok: true, message: "Recorded." };
  },
});
const defs: Record<string, ActionDef> = { test_record_words: record as unknown as ActionDef };
const lookup = (name: string) => defs[name] ?? (REGISTRY as unknown as Record<string, ActionDef>)[name];

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Words", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const file = db
    .insert(S.package_items)
    .values({ rfp_id: rfp.rfp_id, source_type: "portal_download", normalized_display_name: "Addendum 2.pdf", captured_by: "joanna.neal", storage_reference: "data/packages/addendum-2.pdf" })
    .returning()
    .get();
  const line = db
    .insert(S.document_chunks)
    .values({ package_item_id: file.package_item_id, rfp_id: rfp.rfp_id, ordinal: 0, locator_type: "page", locator_value: "3", text: "Proposals are due October 30 at 2 p.m. Central.", char_count: 46 })
    .returning()
    .get();
  const conversation = db.insert(S.ask_conversations).values({ person_id: "p-joanna", actor_id: "joanna.neal", scope: "rfp", rfp_id: rfp.rfp_id }).returning().get();
  db.insert(S.ask_turns).values({ turn_id: TURN, conversation_id: conversation.conversation_id, ordinal: 0, actor_id: "joanna.neal", tier: "fast" }).run();
  db.insert(S.ask_parts).values({ turn_id: TURN, role: "user", step: 0, ordinal: 0, part: { type: "text", text: "Dana says the pilot starts in March. Record it." } }).run();
  const card = (id: string) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()!;
  return { db, rfp_id: rfp.rfp_id, file: file.package_item_id, line: line.chunk_id, conversation: conversation.conversation_id, card };
}

async function minted(db: ReturnType<typeof setup>["db"], input: Record<string, unknown>, source: string | null) {
  const r = await mintCard(db, record, joanna, input, { source });
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

describe("the words a card's wording came from", () => {
  it("are read from the record Ask names, or from the person's own message, never from Ask's text", () => {
    const { db, line, file } = setup();
    expect(resolveSource(db, line, TURN, "joanna.neal")).toMatchObject({ words: "Proposals are due October 30 at 2 p.m. Central.", label: "Addendum 2.pdf", detail: "page 3", outside: "buyer_file", ref: { source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: "3" } });
    expect(resolveSource(db, MESSAGE, TURN, "joanna.neal")).toMatchObject({ words: "Dana says the pilot starts in March. Record it.", label: "your message" });
    expect(resolveSource(db, MESSAGE, TURN, "joanna.neal")).not.toHaveProperty("outside");
    expect(resolveSource(db, "no-such-record", TURN, "joanna.neal")).toBeNull();
    expect(resolveSource(db, MESSAGE, "another-turn", "joanna.neal")).toBeNull();
  });

  it("are nothing on a practice RFP the person can't see, as the RFP itself is (D-132)", () => {
    const { db, rfp_id, line } = setup();
    const ref = db
      .insert(S.source_references)
      .values({ source_object_type: "package_item", source_object_id: db.select().from(S.package_items).get()!.package_item_id, locator_type: "page", locator_value: "3", evidence_text: "Proposals are due October 30.", captured_by: "extract.run" })
      .returning()
      .get().source_reference_id;
    db.insert(S.practice_rfps).values({ rfp_id, actor_id: "joanna.neal" }).run();
    expect(resolveSource(db, line, TURN, "joanna.neal")).not.toBeNull();
    expect(resolveSource(db, ref, TURN, "joanna.neal")).not.toBeNull();
    for (const source of [line, ref]) expect(resolveSource(db, source, TURN, "neil.ortiz"), source).toBeNull();
    db.update(S.practice_rfps).set({ retired_at: new Date().toISOString() }).run();
    expect(resolveSource(db, line, TURN, "joanna.neal")).toBeNull();
  });
});

describe("Ask's wording goes on the card only beside its source (H2a)", () => {
  it("refuses a card with no source, or one that holds no words", async () => {
    const { db, rfp_id } = setup();
    for (const source of [null, "no-such-record"]) {
      const r = await mintCard(db, record, joanna, { rfp_id, words: "March" }, { source });
      expect(r).toMatchObject({ ok: false, code: "invalid_input" });
      expect(r.ok ? "" : r.message).toMatch(/^This card shows your wording only beside the words it came from/);
    }
    expect(db.select().from(S.proposed_changes).all()).toEqual([]);
  });

  it("stores the source's words on the card, and draws them beside Ask's wording with where they come from suggested", async () => {
    const { db, rfp_id, line, card } = setup();
    const id = await minted(db, { rfp_id, words: "Proposals are due October 30." }, line);
    expect(card(id).preview).toMatchObject({ source: line, quotes: [{ words: "Proposals are due October 30 at 2 p.m. Central.", label: "Addendum 2.pdf", outside: "buyer_file" }] });
    const view = (await cardViews(db, joanna, [TURN], lookup))[id];
    expect(view.wording).toEqual([{ name: "words", label: "The words", kind: "words", value: "Proposals are due October 30." }]);
    expect(view.quotes).toHaveLength(1);
    // The person's own field stays empty; the source's name is only suggested beside it (review addition 3).
    expect(view.person).toEqual([expect.objectContaining({ name: "where", suggested: "Addendum 2.pdf, page 3" })]);
    // From the person's own message, nothing is suggested: their own name doesn't say where the value comes from.
    const fromMessage = await minted(db, { rfp_id, words: "The pilot starts in March." }, MESSAGE);
    expect((await cardViews(db, joanna, [TURN], lookup))[fromMessage].person?.[0].suggested).toBeNull();
  });
});

describe("the press re-reads the source and records what the person changed (H2b)", () => {
  it("runs with the person's wording, and every event names the card, its source and the fields they changed", async () => {
    const { db, rfp_id, line } = setup();
    const id = await minted(db, { rfp_id, words: "Proposals are due October 30." }, line);
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { words: "Proposals are due October 30 at 2 p.m. Central.", where: "Addendum 2, page 3" } }, lookup);
    expect(r).toMatchObject({ ok: true });
    expect(ran).toEqual([{ rfp_id, words: "Proposals are due October 30 at 2 p.m. Central.", where: "Addendum 2, page 3" }]);
    const ranEvent = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.details_edited")).get()!;
    expect(ranEvent.metadata).toMatchObject({ via: "ask", wording: { card: id, source: line, edited: ["words"] } });
  });

  it("records an unchanged wording as not edited", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, { rfp_id, words: "The pilot starts in March." }, MESSAGE);
    await press(db, maker, { card_id: id, decision: "accepted", edits: { where: "Dana Ruiz, by phone" } }, lookup);
    const ranEvent = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.details_edited")).get()!;
    expect(ranEvent.metadata).toMatchObject({ wording: { card: id, source: MESSAGE, edited: [] } });
  });

  it("refuses when the source's words changed after the card was made, and runs nothing", async () => {
    const { db, rfp_id, line } = setup();
    const id = await minted(db, { rfp_id, words: "Proposals are due October 30." }, line);
    db.update(S.document_chunks).set({ text: "Proposals are due November 6 at 2 p.m. Central." }).where(eq(S.document_chunks.chunk_id, line)).run();
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { where: "Addendum 2" } }, lookup);
    expect(r).toMatchObject({ ok: false, code: "moved_on" });
    expect(r.ok ? "" : r.message).toMatch(/the words it came from changed after this card was made/);
    expect(ran).toEqual([]);
    expect((await cardViews(db, joanna, [TURN], lookup))[id]).toMatchObject({ stale: expect.stringMatching(/the words it came from/), fresh: true });
  });

  it("still needs the person's own field: Ask's wording never fills it", async () => {
    const { db, rfp_id, line } = setup();
    const id = await minted(db, { rfp_id, words: "Proposals are due October 30." }, line);
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "invalid_input" });
    expect(ran).toEqual([]);
  });
});

describe("Ask names a source it read in this conversation", () => {
  const ctx = (db: ReturnType<typeof setup>["db"], conversation_id: string, read: ReadonlySet<string>) =>
    toolsFor({ db, principal: joanna, turn_id: TURN, conversation_id, memo: { clear() {} } as never, defs: [record as unknown as ActionDef], read });
  const call = (tools: ReturnType<typeof toolsFor>, input: Record<string, unknown>) =>
    (tools.test_record_words.execute as unknown as (i: unknown, o: { toolCallId: string; messages: never[] }) => Promise<Record<string, unknown>>)(input, { toolCallId: `c-${Math.random()}`, messages: [] });

  it("takes `source` on the tool, and refuses one the conversation never read", async () => {
    const { db, rfp_id, line, conversation } = setup();
    const tools = ctx(db, conversation, new Set());
    expect(Object.keys((tools.test_record_words.inputSchema as unknown as z.ZodObject).shape).sort()).toEqual(["rfp_id", "source", "words"]);
    expect(await call(tools, { rfp_id, words: "October 30", source: line })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(db.select().from(S.proposed_changes).all()).toEqual([]);
  });

  it("makes the card from a record it read, or from the person's message", async () => {
    const { db, rfp_id, line, conversation } = setup();
    const tools = ctx(db, conversation, new Set([line]));
    expect(await call(tools, { rfp_id, words: "October 30", source: line.toUpperCase() })).toMatchObject({ ok: true, card: expect.any(Object) });
    expect(await call(tools, { rfp_id, words: "March", source: MESSAGE })).toMatchObject({ ok: true, card: expect.any(Object) });
    const cards = db.select().from(S.proposed_changes).all();
    expect(cards.map((c) => c.action_input)).toEqual([
      { rfp_id, words: "October 30" },
      { rfp_id, words: "March" },
    ]);
  });
});

describe("the trusted record says it was pressed on Ask's card (H2b, review addition 4)", () => {
  it("writes a confirmed field's source words as its own source reference, under the presser's name", async () => {
    const { db, rfp_id, file } = setup();
    const ref = db
      .insert(S.source_references)
      .values({ source_object_type: "package_item", source_object_id: file, locator_type: "page", locator_value: "3", evidence_text: "Proposals are due October 30 at 2 p.m. Central.", captured_by: "extract.run" })
      .returning()
      .get();
    const field = db
      .insert(S.extracted_fields)
      .values({ rfp_id, field_name: "issuer_name", extracted_value: "City of Regina", confidence: 0.7, status: "ambiguous", source_reference_ids: [ref.source_reference_id] })
      .returning()
      .get();
    const def = REGISTRY.extracted_field_confirm as unknown as ActionDef;
    const made = await mintCard(db, def, joanna, { rfp_id, extracted_field_id: field.extracted_field_id, human_value: "City of Regina" });
    if (!made.ok) throw new Error(made.message);
    expect((await press(db, maker, { card_id: made.card_id, decision: "accepted" }, lookup)).ok).toBe(true);
    const after = db.select().from(S.extracted_fields).where(eq(S.extracted_fields.extracted_field_id, field.extracted_field_id)).get()!;
    expect(after).toMatchObject({ status: "human_confirmed", human_value: "City of Regina", confirmed_by: "joanna.neal" });
    expect(after.source_reference_ids).toHaveLength(2);
    const kept = db.select().from(S.source_references).where(eq(S.source_references.source_reference_id, after.source_reference_ids[1])).get()!;
    expect(kept).toMatchObject({ source_object_type: "package_item", source_object_id: file, locator_value: "3", evidence_text: "Proposals are due October 30 at 2 p.m. Central.", captured_by: "joanna.neal" });
    const confirmed = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "extraction.field_confirmed")).get()!;
    expect(confirmed.metadata).toMatchObject({ via: "ask", wording: { card: made.card_id, source: null, edited: [] } });
  });

  it("refuses a field the reader found in no words", async () => {
    const { db, rfp_id } = setup();
    const field = db.insert(S.extracted_fields).values({ rfp_id, field_name: "issuer_name", extracted_value: "City of Regina", confidence: 0.7, status: "ambiguous" }).returning().get();
    const made = await mintCard(db, REGISTRY.extracted_field_confirm as unknown as ActionDef, joanna, { rfp_id, extracted_field_id: field.extracted_field_id, human_value: "City of Regina" });
    expect(made).toMatchObject({ ok: false, code: "invalid_input" });
    expect(made.ok ? "" : made.message).toMatch(/^The record holds no words this value came from/);
  });

  it("saves a library entry's new words via Ask, naming the card", async () => {
    const { db } = setup();
    const entry = db
      .insert(S.content_items)
      .values({ title: "Call recording", content_type: "atomic_answer", content_text_or_reference: "Calls are recorded.", content_hash: "h", trust_status: "approved_trusted", origin: "test" })
      .returning()
      .get();
    const def = REGISTRY.library_entry_edit_approve as unknown as ActionDef;
    const made = await mintCard(db, def, { ...joanna }, { content_item_id: entry.content_item_id, title: null, body: "Calls are recorded and kept for 90 days.", base_version: null }, { source: MESSAGE });
    if (!made.ok) throw new Error(made.message);
    expect((await press(db, maker, { card_id: made.card_id, decision: "accepted" }, lookup)).ok).toBe(true);
    const version = db.select().from(S.content_item_versions).where(eq(S.content_item_versions.version, 2)).get()!;
    expect(version).toMatchObject({ content_item_id: entry.content_item_id, via: "ask", related_object_id: made.card_id, actor_id: "joanna.neal", body: "Calls are recorded and kept for 90 days." });
  });
});
