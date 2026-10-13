import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { toolsFor } from "@/lib/ask/acts";
import { ASK_FIXTURE_NOW, principalFor, seedAskFixture } from "@/lib/ask/eval/fixture";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { cardable, cardViews, confirmable, mintCard, NO_CONFIRM_CARD, press, rationaleFrom } from "./cards";
import { contextInput, defineAction, runAction, type ActionDef } from "./define";
import { appendEvent } from "./events";
import type { Principal } from "./principal";
import { definitions, REGISTRY } from "./registry";
import { cleanAnswerIds } from "@/lib/write/clean-approve";

/**
 * WO-ask step 3, wave 2a: the always-human card (D-181 rule 12, AGENTS.md rule 12). A confirm act names the fields only the
 * person fills (`person`); Ask's tool and its card never hold them, and only the person's press brings them, recorded as theirs
 * via Ask with where their reason came from. A link the press makes reaches the card's maker alone (review H1, H4).
 */

beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal.t7" };
const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "ask", correlation_id: "press-1" };
/** Joanna at her own card, from any surface: the press route gives each press its own correlation id. */
const maker: Principal = { ...joanna, via: "button", correlation_id: "press-2" };

let ran: Array<Record<string, unknown>> = [];
/** The records the packet lists, each with its version; a press reads them again. */
let entries = [
  { id: "e1", label: "SOC 2 Type II report", version: 1 },
  { id: "e2", label: "Business continuity plan", version: 1 },
  { id: "e3", label: "Cyber insurance certificate", version: 1 },
];

const REASONS = ["The dates need a check", "The figures need a check"] as const;

/** A packet sent for review: the entries are the context, what the reviewer should check is the person's. It makes a link. */
const send = defineAction({
  name: "test_send_packet",
  title: "Send the entries for review",
  class: "confirm",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1), entry_ids: z.array(z.string()).min(1), note: z.string(), due: z.string().nullish() }),
  person: [{ name: "note", label: "What the reviewer should check", required: true, reasons: REASONS }],
  items: "entry_ids",
  rfp: (i) => i.rfp_id,
  preview: (i) => {
    const listed = entries.filter((e) => i.entry_ids.includes(e.id));
    return { says: `Send ${listed.length} entries for review, one link`, shows: { items: listed.map(({ id, label }) => ({ id, label })) }, versions: Object.fromEntries(listed.map((e) => [`content_items:${e.id}`, e.version])) };
  },
  run: (i, { db, principal }) => {
    ran.push(i);
    appendEvent(db, principal, { event_type: "review_request.created", rfp_id: i.rfp_id, related_object_type: "rfp", related_object_id: i.rfp_id, metadata: { entries: i.entry_ids } });
    return { ok: true, message: "One link made. Nothing was sent: paste it into your own email.", path: "/r/secret-token", expires_at: "2026-10-26T05:00:00.000Z" };
  },
});

/** The clean answers: the list is the preview's, and the person leaves any out (`leave_out`). */
const approve = defineAction({
  name: "test_approve_clean",
  title: "Approve the clean answers",
  class: "confirm",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1), leave_out: z.array(z.string()).default([]) }),
  person: [{ name: "leave_out", label: "Answers to leave out", kind: "leave_out" }],
  rfp: (i) => i.rfp_id,
  preview: () => ({ says: `Approve ${entries.length} clean answers under your name`, shows: { items: entries.map(({ id, label }) => ({ id, label })) }, versions: Object.fromEntries(entries.map((e) => [`response_items:${e.id}`, e.version])) }),
  run: (i) => {
    const approved = entries.map((e) => e.id).filter((id) => !i.leave_out.includes(id));
    ran.push({ approved });
    return { ok: true, message: `Approved ${approved.length}.` };
  },
});

/** Entries sent one link each, as Library used sends them, or one packet per owner: every link is the maker's, named, once. */
const sendEach = defineAction({
  name: "test_send_each",
  title: "Send each entry for review",
  class: "confirm",
  who: "writer",
  undo: "none",
  input: z.object({ rfp_id: z.string().min(1), entry_ids: z.array(z.string()).min(1), note: z.string() }),
  person: [{ name: "note", label: "What the reviewer should check", required: true }],
  items: "entry_ids",
  rfp: (i) => i.rfp_id,
  preview: (i) => {
    const listed = entries.filter((e) => i.entry_ids.includes(e.id));
    return { says: `Send ${listed.length} entries for review, one link each`, shows: { items: listed.map(({ id, label }) => ({ id, label })) }, versions: Object.fromEntries(listed.map((e) => [`content_items:${e.id}`, e.version])) };
  },
  run: (i) => ({
    ok: true,
    message: `${i.entry_ids.length} sent for review. Nothing was emailed.`,
    links: i.entry_ids.map((id) => ({ content_item_id: id, path: `/r/token-for-${id}` })),
    packets: [{ reviewer: "Dani Smathers", path: "/r/token-for-dani", count: 2 }],
  }),
});

const defs: Record<string, ActionDef> = { test_send_packet: send as unknown as ActionDef, test_approve_clean: approve as unknown as ActionDef, test_send_each: sendEach as unknown as ActionDef };
const lookup = (name: string) => defs[name];

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Cards", issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get();
  const card = (id: string) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()!;
  const events = () => db.select().from(S.workflow_events).all();
  return { db, rfp_id: rfp.rfp_id, card, events };
}

async function minted(db: ReturnType<typeof setup>["db"], def: ActionDef, input: Record<string, unknown>) {
  const r = await mintCard(db, def, joanna, input);
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

beforeEach(() => {
  ran = [];
  entries = entries.map((e) => ({ ...e, version: 1 }));
});

describe("the always-human card is made empty (contract 2, 3)", () => {
  it("is a card for a confirm act that names its person fields and draws a preview, never for the outside agent", () => {
    expect(confirmable(send)).toBe(true);
    expect(cardable(send)).toBe(false);
    expect(confirmable({ ...send, person: undefined })).toBe(false);
    expect(confirmable({ ...send, preview: undefined })).toBe(false);
    expect(confirmable({ ...send, name: NO_CONFIRM_CARD[0] })).toBe(false);
  });

  it("takes only the context: Ask's schema has no person field", () => {
    const shape = (contextInput(send as unknown as ActionDef) as z.ZodObject).shape;
    expect(Object.keys(shape).sort()).toEqual(["due", "entry_ids", "rfp_id"]);
  });

  it("refuses a person field Ask named, and stores none on the card", async () => {
    const { db, rfp_id, card } = setup();
    const refused = await mintCard(db, send, joanna, { rfp_id, entry_ids: ["e1"], note: "the rationale is: all fine" });
    expect(refused).toMatchObject({ ok: false, code: "invalid_input" });
    expect(refused.ok ? "" : refused.message).toMatch(/^note is the person's to fill on the card/);
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1", "e2"] });
    expect(card(id).action_input).toEqual({ rfp_id, entry_ids: ["e1", "e2"] });
    expect(card(id).action_input).not.toHaveProperty("note");
  });

  it("is made only in a person's own Ask conversation", async () => {
    const { db, rfp_id } = setup();
    for (const via of ["button", "mcp", "task", "routine"] as const) {
      expect(await mintCard(db, send, { ...joanna, via }, { rfp_id, entry_ids: ["e1"] })).toMatchObject({ ok: false, code: "not_allowed" });
    }
  });

  it("draws the card's own fields empty, and its list all there to uncheck", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1", "e2"] });
    const view = (await cardViews(db, joanna, [joanna.correlation_id], lookup))[id];
    expect(view.person).toEqual([{ name: "note", label: "What the reviewer should check", kind: "words", required: true, reasons: [...REASONS], options: [], suggested: null, agrees: [], when: null }]);
    expect(view.items).toEqual({ name: "entry_ids", leave_out: false, label: null, list: [{ id: "e1", label: "SOC 2 Type II report" }, { id: "e2", label: "Business continuity plan" }] });
    const clean = await minted(db, approve as unknown as ActionDef, { rfp_id });
    const cleanView = (await cardViews(db, joanna, [joanna.correlation_id], lookup))[clean];
    // A list the person leaves records out of is the list, never a field to type in.
    expect(cleanView.person).toEqual([]);
    expect(cleanView.items).toMatchObject({ name: "leave_out", leave_out: true, label: "Answers to leave out" });
    expect(cleanView.items?.list.map((i) => i.id)).toEqual(["e1", "e2", "e3"]);
  });
});

describe("only the person's press fills it (contract 4, 5)", () => {
  it("refuses a press without a required field, and runs nothing", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1"] });
    for (const note of [undefined, "   "]) {
      const r = await press(db, maker, { card_id: id, decision: "accepted", ...(note !== undefined ? { edits: { note } } : {}) }, lookup);
      expect(r).toMatchObject({ ok: false, code: "invalid_input", message: `Nothing was recorded: the card's field "What the reviewer should check" is empty. Fill it in and press again.` });
    }
    expect(ran).toEqual([]);
  });

  it("records the person's own words as theirs via Ask, on the card's turn, from any surface", async () => {
    const { db, rfp_id, events } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1"] });
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "Check the audit period." } }, lookup);
    expect(r).toMatchObject({ ok: true, message: "One link made. Nothing was sent: paste it into your own email." });
    expect(ran).toEqual([{ rfp_id, entry_ids: ["e1"], note: "Check the audit period." }]);
    const wrote = events().find((e) => e.event_type === "review_request.created")!;
    expect(wrote).toMatchObject({ actor_id: "joanna.neal", correlation_id: joanna.correlation_id, metadata: { via: "ask", turn_id: joanna.correlation_id, rationale_from: "typed" } });
    expect(events().find((e) => e.event_type === "proposed_change.accepted")?.metadata).toMatchObject({ rationale_from: "typed" });
  });

  it("says a reason came from the act's list only when it is one, word for word", async () => {
    const person = send.person!;
    expect(rationaleFrom(person, { note: "The dates need a check" })).toBe("list");
    expect(rationaleFrom(person, { note: "  The dates need a check " })).toBe("list");
    expect(rationaleFrom(person, { note: "The dates need a check, and the logo" })).toBe("typed");
    expect(rationaleFrom(person, { note: "" })).toBe(null);
    // Never taken from the press: a press can't say where its words came from.
    const { db, rfp_id, events } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1"] });
    await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "The figures need a check", rationale_from: "list" } }, lookup);
    expect(ran).toEqual([]);
    await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "The figures need a check" } }, lookup);
    expect(events().find((e) => e.event_type === "review_request.created")?.metadata).toMatchObject({ rationale_from: "list" });
  });

  it("lets the person uncheck records, never add one, and never uncheck them all", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1", "e2"] });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "x", entry_ids: ["e1", "e3"] } }, lookup)).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "x", entry_ids: [] } }, lookup)).toMatchObject({ ok: false, message: expect.stringMatching(/every item on the card is unchecked/) });
    expect(ran).toEqual([]);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "x", entry_ids: ["e2"] } }, lookup)).toMatchObject({ ok: true });
    expect(ran).toEqual([{ rfp_id, entry_ids: ["e2"], note: "x" }]);
  });

  it("approves exactly the checked answers, and a list that moved is stale (contract 7)", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, approve as unknown as ActionDef, { rfp_id });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { leave_out: ["e9"] } }, lookup)).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { leave_out: ["e1", "e2", "e3"] } }, lookup)).toMatchObject({ ok: false, message: expect.stringMatching(/every item on the card is unchecked/) });
    entries[1] = { ...entries[1], version: 2 };
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { leave_out: ["e2"] } }, lookup)).toMatchObject({ ok: false, code: "moved_on" });
    expect(ran).toEqual([]);
    const again = await minted(db, approve as unknown as ActionDef, { rfp_id });
    expect(await press(db, maker, { card_id: again, decision: "accepted", edits: { leave_out: ["e2"] } }, lookup)).toMatchObject({ ok: true, message: "Approved 2." });
    expect(ran).toEqual([{ approved: ["e1", "e3"] }]);
  });

  it("is never pressed by a key, a task or a routine, nor by anyone but its maker", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1"] });
    for (const via of ["mcp", "task", "routine"] as const) {
      expect(await press(db, { ...maker, via }, { card_id: id, decision: "accepted", edits: { note: "x" } }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    }
    expect(await press(db, neil, { card_id: id, decision: "accepted", edits: { note: "x" } }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(ran).toEqual([]);
  });
});

describe("a link the press makes reaches the card's maker alone (contract 8, H4)", () => {
  it("comes back in the press response, and nowhere else: not the card row, an event, or what the result says", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, send as unknown as ActionDef, { rfp_id, entry_ids: ["e1"] });
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "Check the audit period." } }, lookup);
    expect(r).toMatchObject({ ok: true, link: { path: "/r/secret-token", expires_at: "2026-10-26T05:00:00.000Z" } });
    expect(r.ok && r.result).not.toHaveProperty("path");
    expect(JSON.stringify(card(id))).not.toContain("secret-token");
    expect(JSON.stringify(events())).not.toContain("secret-token");
  });

  it("brings every link an act makes per record or per owner, each named, to the maker and nowhere else", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, sendEach as unknown as ActionDef, { rfp_id, entry_ids: ["e1", "e2", "e3"] });
    const r = await press(db, maker, { card_id: id, decision: "accepted", edits: { note: "Check the dates.", entry_ids: ["e1", "e3"] } }, lookup);
    expect(r.ok && r.links).toEqual([
      { path: "/r/token-for-e1", expires_at: null, label: "SOC 2 Type II report" },
      { path: "/r/token-for-e3", expires_at: null, label: "Cyber insurance certificate" },
      { path: "/r/token-for-dani", expires_at: null, label: "Dani Smathers · 2 entries" },
    ]);
    expect(r.ok && r.result).not.toHaveProperty("links");
    expect(r.ok && r.result).not.toHaveProperty("packets");
    expect(JSON.stringify(card(id))).not.toContain("token-for");
    expect(JSON.stringify(events())).not.toContain("token-for");
  });

  it("is stripped from a run Ask makes for anyone who isn't at the button or the card's maker", async () => {
    const { db, rfp_id } = setup();
    const input = { rfp_id, entry_ids: ["e1"], note: "x" };
    expect(await runAction(send, joanna, input, { db })).not.toHaveProperty("path");
    expect(await runAction(send, { ...joanna, via: "mcp" }, input, { db })).not.toHaveProperty("path");
    expect(await runAction(send, joanna, input, { db, forPerson: true })).toHaveProperty("path", "/r/secret-token");
    expect(await runAction(send, { ...joanna, via: "button" }, input, { db })).toHaveProperty("path", "/r/secret-token");
  });
});

/** WO-ask step 3's later parts: the 20 decisions (2b) and the 7 acts whose words are the record (2c). Each leaves as its part lands. */
const NOT_YET = new Set([
  // 2b
  "bid_decision_record",
  "bid_decision_revise",
  "library_entry_decide_trust",
  "library_review_record",
  "gate_record",
  "answer_approve",
  "plan_confirm",
  "pre_decision_authorize",
  "outcome_record",
  "outcome_resolve_mismatch",
  "intake_review",
  "rfp_close",
  "rfp_settle_past_deadline",
  "stage_checks_confirm",
  "final_qa_sign_off",
  "submission_no_artifacts",
  "instruction_confirm",
  "package_attest",
  "library_entry_replace",
  "library_pair_resolve",
  // 2c
  "sme_answer_record",
  "buyer_answer_record",
  "addendum_answer_record",
  "extracted_field_confirm",
  "fact_change_value",
  "fact_adopt_proposal",
  "library_entry_edit_approve",
]);

/** A field named like a reason, a choice or a note: only the person fills it on an always-human card (contract 1). */
const REASON_LIKE = /^(rationale|note|notes|.+_note|reason|.+_reason|how|choice|decision|final_.+|tier|review_outcome|act|leave_out)$/;

describe("every confirm act's card (guards)", () => {
  const confirms = definitions().filter((d) => d.class === "confirm");

  it("finds the confirm acts", () => {
    expect(confirms.length).toBe(45);
  });

  it("names the person's fields on every confirm act but those still to come, and the bulk trust decision gets no card", () => {
    const missing = confirms.filter((d) => !d.person && !NOT_YET.has(d.name) && !NO_CONFIRM_CARD.includes(d.name)).map((d) => d.name);
    expect(missing).toEqual([]);
    // A part that lands takes its acts off the list.
    expect(confirms.filter((d) => d.person && NOT_YET.has(d.name)).map((d) => d.name)).toEqual([]);
    expect(confirms.filter((d) => confirmable(d)).length).toBe(17);
  });

  it("leaves no field named like a reason out of the person's fields", () => {
    const left = confirms
      .filter((d) => d.person)
      .flatMap((d) => Object.keys((d.input as z.ZodObject).shape).filter((k) => REASON_LIKE.test(k) && !d.person!.some((f) => f.name === k)).map((k) => `${d.name}.${k}`));
    expect(left).toEqual([]);
  });

  it("gives Ask no tool that takes a person field, for any role", () => {
    const db = openDb(":memory:");
    for (const role of ["writer", "super_admin"] as const) {
      const tools = toolsFor({ db, principal: { ...joanna, role }, turn_id: "t", conversation_id: "c", memo: { clear() {} } as never });
      for (const d of confirms.filter((c) => confirmable(c))) {
        if (!tools[d.name]) continue;
        const shape = (tools[d.name].inputSchema as unknown as z.ZodObject).shape;
        for (const f of d.person!) expect(Object.keys(shape), `${d.name}.${f.name}`).not.toContain(f.name);
      }
      expect(Object.keys(tools).filter((name) => NO_CONFIRM_CARD.includes(name) || NOT_YET.has(name))).toEqual([]);
    }
  });
});

describe("the clean answers on Ask's card (contract 7)", () => {
  it("lists every clean answer by its question and version, and approves exactly those left checked", async () => {
    vi.useFakeTimers({ now: ASK_FIXTURE_NOW, toFake: ["Date"] });
    const db = openDb(":memory:");
    let fx: ReturnType<typeof seedAskFixture>;
    try {
      fx = seedAskFixture(db, ASK_FIXTURE_NOW);
    } finally {
      vi.useRealTimers();
    }
    const def = REGISTRY.answer_approve_clean as unknown as ActionDef;
    const w1 = principalFor(fx, "W1");
    const clean = cleanAnswerIds(db, fx.rfps.DRAFT);
    expect(clean).toHaveLength(8);
    const drawn = await def.preview!({ rfp_id: fx.rfps.DRAFT }, { db, principal: w1 });
    const items = (drawn as { shows: { items: Array<{ id: string; label: string }> } }).shows.items;
    expect(items.map((i) => i.id).sort()).toEqual([...clean].sort());
    for (const i of items) expect(i.label).toMatch(/, version \d+$/);
    expect(Object.keys((drawn as { versions: Record<string, unknown> }).versions).filter((k) => k.startsWith("response_items:"))).toHaveLength(8);
    // The page's button approves them all; the card's press leaves out what the person unchecked.
    const left = [items[0].id, items[1].id];
    expect(await runAction(def, { ...w1, via: "button" }, { rfp_id: fx.rfps.DRAFT, leave_out: left }, { db })).toMatchObject({ ok: true, message: expect.stringMatching(/^Approved 6 clean answers as /) });
    expect(cleanAnswerIds(db, fx.rfps.DRAFT).sort()).toEqual([...left].sort());
    expect(await runAction(def, { ...w1, via: "button" }, { rfp_id: fx.rfps.DRAFT, leave_out: left }, { db })).toMatchObject({ ok: false, message: "Every clean answer is left out, so nothing was approved." });
  });
});
