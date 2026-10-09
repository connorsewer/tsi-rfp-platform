import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { batch, batchesFor, decideProposed, pendingFor, pendingTargets, propose, SEEN_UNKNOWN } from "@/lib/changes/proposed";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { openConversation, startTurn } from "@/lib/ask/store";
import { editResponse } from "@/lib/review/states";
import { activityView } from "@/lib/activity/activity-view";
import { doneToday } from "@/lib/today/acts";
import { cardViews, leaveTurnCards, mintCard, press } from "./cards";
import { defineAction, type ActionDef } from "./define";
import { appendEvent } from "./events";
import type { Principal } from "./principal";
import { isActionRefusal, refuse } from "./refusal";

// Ask may act here (WO-ask step 2: ASK_ACTS on top of ASK and CSP=enforce); define.test.ts covers it off.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

// WO-ask step 0b (H1, H2): typed changes, cards made on the server, and one press.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal.t7" };
const neil: Principal = { person_id: "p-neil", actor_id: "neil.brooks", role: "writer", via: "ask", correlation_id: "press-1" };
/** Joanna at her own card: the press route gives each press its own correlation id. */
const maker: Principal = { ...joanna, correlation_id: "press-2" };

/** The record the act changes, with its version: a press reads it again. */
const task = { title: "Call the buyer", version: 1 };
let runs = 0;

const rename = defineAction({
  name: "test_rename_task",
  title: "Rename a task",
  class: "show",
  who: "writer",
  undo: "reversed",
  input: z.object({ rfp_id: z.string().min(1), task_id: z.string().min(1), title: z.string().min(1, { error: "Name the task." }) }),
  rfp: (i) => i.rfp_id,
  editable: ["title"],
  preview: (i) => ({ says: `Rename "${task.title}" to "${i.title}"`, shows: { before: task.title, after: i.title }, versions: { [`tasks:${i.task_id}`]: task.version } }),
  run: (i, { db, principal }) => {
    runs++;
    if (i.title === "nope") return { ok: false, message: "That name is taken." };
    task.title = i.title;
    task.version++;
    appendEvent(db, principal, { event_type: "task.renamed", rfp_id: i.rfp_id, related_object_type: "task", related_object_id: i.task_id, metadata: { title: i.title } });
    return { ok: true, message: `Renamed to ${i.title}.` };
  },
});
const defs: Record<string, ActionDef> = { test_rename_task: rename as unknown as ActionDef };
const lookup = (name: string) => defs[name];

function setup(state: "drafting" | "won_closed" = "drafting") {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Cards", issuer_name: "Issuer", lifecycle_state: state }).returning().get();
  const card = (id: string) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, id)).get()!;
  const events = (type: (typeof S.workflow_events.$inferSelect)["event_type"]) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type)).all();
  return { db, rfp_id: rfp.rfp_id, card, events };
}

async function minted(db: ReturnType<typeof setup>["db"], rfp_id: string, title = "Call SGI's buyer") {
  const r = await mintCard(db, rename, joanna, { rfp_id, task_id: "t1", title });
  if (!r.ok) throw new Error(r.message);
  return r.card_id;
}

beforeEach(() => {
  task.title = "Call the buyer";
  task.version = 1;
  runs = 0;
});

describe("mintCard (H2)", () => {
  it("stores the act, its input, its preview, the versions it read and a seal, on the turn", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, rfp_id);
    expect(card(id)).toMatchObject({
      source: "chat",
      batch_id: "ask.joanna.neal.t7",
      rfp_id,
      target_type: "action",
      target_id: "test_rename_task",
      action: "test_rename_task",
      action_input: { rfp_id, task_id: "t1", title: "Call SGI's buyer" },
      preview: { says: `Rename "Call the buyer" to "Call SGI's buyer"`, shows: { before: "Call the buyer", after: "Call SGI's buyer" } },
      proposed_text: `Rename "Call the buyer" to "Call SGI's buyer"`,
      versions_read: { "tasks:t1": 1 },
      decision: "pending",
      created_by: "joanna.neal",
    });
    expect(card(id).seal).toMatch(/^[0-9a-f]{64}$/);
    expect(events("proposed_change.proposed")).toMatchObject([{ correlation_id: "ask.joanna.neal.t7", actor_id: "joanna.neal", related_object_id: id, metadata: { via: "ask", action: "test_rename_task" } }]);
    expect(runs).toBe(0);
  });

  it("gives a show act and a do act a card; a confirm act waits for the always-human form, and the line has none", async () => {
    const { db, rfp_id } = setup();
    for (const cls of ["confirm", "line"] as const) {
      const def = defineAction({ ...rename, name: `test_${cls}_act`, class: cls });
      await expect(mintCard(db, def, joanna, { rfp_id, task_id: "t1", title: "x" })).rejects.toThrow(/only a show or do act gets a card/);
    }
    const final = defineAction({ ...rename, name: "test_final_act", class: "do", undo: "none" });
    expect(await mintCard(db, final, joanna, { rfp_id, task_id: "t1", title: "x" })).toMatchObject({ ok: true, says: 'Rename "Call the buyer" to "x"' });
    // One Undo reverses runs when Ask calls it, but a marked conversation can put it on a card instead (ASK_ACTS_MARKED=cards).
    const reversible = defineAction({ ...rename, name: "test_reversible_act", class: "do", undo: "reversed" });
    expect(await mintCard(db, reversible, joanna, { rfp_id, task_id: "t1", title: "y" })).toMatchObject({ ok: true, says: 'Rename "Call the buyer" to "y"' });
    const blind = defineAction({ ...rename, name: "test_blind", preview: undefined });
    await expect(mintCard(db, blind, joanna, { rfp_id, task_id: "t1", title: "x" })).rejects.toThrow(/no preview/);
  });

  it("checks the input, the role and the closed RFP before a card is made", async () => {
    const { db, rfp_id } = setup();
    expect(await mintCard(db, rename, joanna, { rfp_id, task_id: "t1", title: "" })).toMatchObject({ ok: false, code: "invalid_input", message: "Name the task." });
    expect(await mintCard(db, rename, { ...joanna, role: "viewer" }, { rfp_id, task_id: "t1", title: "x" })).toMatchObject({ ok: false, code: "not_allowed" });
    const closed = setup("won_closed");
    expect(await mintCard(closed.db, rename, joanna, { rfp_id: closed.rfp_id, task_id: "t1", title: "x" })).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(db.select().from(S.proposed_changes).all()).toHaveLength(0);
  });

  it("makes one card for a tool call sent twice", async () => {
    const { db, rfp_id } = setup();
    const a = await mintCard(db, rename, joanna, { rfp_id, task_id: "t1", title: "x" }, { idempotency_key: "ask.joanna.neal.t7:1" });
    const b = await mintCard(db, rename, joanna, { rfp_id, task_id: "t1", title: "x" }, { idempotency_key: "ask.joanna.neal.t7:1" });
    expect(b).toEqual(a);
    expect(db.select().from(S.proposed_changes).all()).toHaveLength(1);
  });
});

describe("a typed change stays out of the text lists (H1)", () => {
  it("never shows as an answer's redline, and is never accepted as words", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    expect(pendingFor(db, rfp_id)).toEqual([]);
    expect(batch(db, "ask.joanna.neal.t7")).toEqual([]);
    expect(batchesFor(db, rfp_id, "chat")).toEqual([]);
    expect(pendingTargets(db, ["test_rename_task"]).size).toBe(0);
    expect(decideProposed(db, { change_id: id, decision: "accepted", actor_id: "joanna.neal" })).toMatchObject({ ok: false, message: expect.stringMatching(/from its card/) });
    expect(runs).toBe(0);
  });
});

describe("press (H2)", () => {
  it("runs the act for the person who asked for the card, on the card's turn, via Ask", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, rfp_id);
    const r = await press(db, maker, { card_id: id, decision: "accepted" }, lookup);
    expect(r).toMatchObject({ ok: true, message: "Renamed to Call SGI's buyer.", refresh: [`/rfps/${rfp_id}`] });
    expect(task.title).toBe("Call SGI's buyer");
    expect(card(id)).toMatchObject({ decision: "accepted", decided_by: "joanna.neal" });
    // On the card's turn, not the press's own id, so her Undo this turn finds it.
    expect(events("task.renamed")).toMatchObject([{ actor_id: "joanna.neal", correlation_id: "ask.joanna.neal.t7", metadata: { via: "ask", turn_id: "ask.joanna.neal.t7" } }]);
    expect(events("proposed_change.accepted")).toMatchObject([{ actor_id: "joanna.neal", correlation_id: "ask.joanna.neal.t7", related_object_id: id, metadata: { action: "test_rename_task", edited: [], via: "ask", turn_id: "ask.joanna.neal.t7" } }]);
  });

  it("runs nothing from a card made while Ask could act once the switch is off, and leaves it waiting", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, rfp_id);
    vi.stubEnv("ASK_ACTS", "");
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "not_allowed", message: "That change wasn't made: Ask doesn't make changes here. Make it on the page, with its own button." });
    expect(runs).toBe(0);
    expect(card(id)).toMatchObject({ decision: "pending", decided_by: null });
    expect(events("proposed_change.accepted")).toEqual([]);
    // Nor is a new one made.
    expect(await mintCard(db, rename, joanna, { rfp_id, task_id: "t1", title: "Call the buyer back" })).toMatchObject({ ok: false, code: "not_allowed" });
  });

  it("refuses anyone else's press on a card, accepting or leaving it, and writes nothing (not_allowed)", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, rfp_id);
    for (const decision of ["accepted", "rejected"] as const) expect(await press(db, neil, { card_id: id, decision }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    // A super admin is no exception: the card is the person's who asked for it.
    expect(await press(db, { ...neil, role: "super_admin" }, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(runs).toBe(0);
    expect(card(id)).toMatchObject({ decision: "pending", decided_by: null });
    expect([...events("proposed_change.accepted"), ...events("proposed_change.rejected")]).toEqual([]);
  });

  it("lets someone else press a card once its conversation is shared, on their own press, so the maker's Undo this turn leaves it alone", async () => {
    const { db, rfp_id, events } = setup();
    const convo = openConversation(db, joanna, { scope: "rfp", rfp_id });
    if (!convo.ok) throw new Error(convo.message);
    const turn = startTurn(db, joanna, { conversation_id: convo.conversation.conversation_id, message: [{ type: "text", text: "Rename the task" }], tier: "reasoning" });
    if (!turn.ok) throw new Error(turn.message);
    const made = await mintCard(db, rename, { ...joanna, correlation_id: turn.turn_id, turn_id: turn.turn_id }, { rfp_id, task_id: "t1", title: "Call SGI's buyer" });
    if (!made.ok) throw new Error(made.message);
    expect(await press(db, neil, { card_id: made.card_id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });

    db.update(S.ask_conversations).set({ shared_at: "2026-10-09T12:00:00.000Z" }).run();
    expect(await press(db, neil, { card_id: made.card_id, decision: "accepted" }, lookup)).toMatchObject({ ok: true });
    expect(events("task.renamed")).toMatchObject([{ actor_id: "neil.brooks", correlation_id: "press-1" }]);
    expect(events("proposed_change.accepted")).toMatchObject([{ actor_id: "neil.brooks", correlation_id: "press-1", metadata: { batch_id: turn.turn_id } }]);
    // Nor do they name her turn.
    for (const e of [...events("task.renamed"), ...events("proposed_change.accepted")]) expect(e.metadata).not.toHaveProperty("turn_id");
    // Joanna's turn holds only the card it made.
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, turn.turn_id)).all().map((e) => e.event_type)).toEqual(["proposed_change.proposed"]);
  });

  it("refuses a card whose version moved, and writes nothing (moved_on)", async () => {
    const { db, rfp_id, card } = setup();
    const id = await minted(db, rfp_id);
    task.version = 2; // someone renamed it on the page meanwhile
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "moved_on" });
    expect(runs).toBe(0);
    expect(card(id).decision).toBe("pending");
  });

  it("runs the edited input, and refuses an edit to a field the card doesn't offer", async () => {
    const { db, rfp_id, events } = setup();
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { task_id: "t2" } }, lookup)).toMatchObject({ ok: false, code: "invalid_input", message: "That press didn't count: the card doesn't offer that change. Make a fresh card with the new value." });
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { title: "Email SGI's buyer", task_id: "t1" } }, lookup)).toMatchObject({ ok: true });
    expect(task.title).toBe("Email SGI's buyer");
    expect(events("proposed_change.accepted")[0].metadata).toMatchObject({ edited: ["title"] });
  });

  it("checks an edit as a run would", async () => {
    const { db, rfp_id, card } = setup();
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "accepted", edits: { title: "" } }, lookup)).toMatchObject({ ok: false, code: "invalid_input", message: "Name the task." });
    expect(card(id).decision).toBe("pending");
  });

  it("presses once: a second press is a stale card", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    const [a, b] = await Promise.all([press(db, maker, { card_id: id, decision: "accepted" }, lookup), press(db, joanna, { card_id: id, decision: "accepted" }, lookup)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "stale_card" });
    expect(runs).toBe(1);
  });

  it("says a press that lost the race was to a dismissed card when the other press dismissed it", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    // The accept waits on the preview drawn again; the dismiss, which awaits nothing, settles first.
    const accepting = press(db, maker, { card_id: id, decision: "accepted" }, lookup);
    const dismissed = await press(db, joanna, { card_id: id, decision: "rejected" }, lookup);
    expect(dismissed).toMatchObject({ ok: true });
    const r = await accepting;
    expect(r).toMatchObject({ ok: false, code: "stale_card" });
    expect(isActionRefusal(r) && r.message).toContain("already dismissed");
    expect(runs).toBe(0);
  });

  it("refuses a card changed after it was made (the seal)", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    db.update(S.proposed_changes).set({ action_input: { rfp_id, task_id: "t1", title: "Something else" } }).where(eq(S.proposed_changes.proposed_change_id, id)).run();
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "stale_card" });
    expect(runs).toBe(0);
  });

  it("leaves the card waiting when the act refuses", async () => {
    const { db, rfp_id, card } = setup();
    const id = await minted(db, rfp_id, "nope");
    // The act's own refusal comes back in the one shape, with a code.
    const r = await press(db, maker, { card_id: id, decision: "accepted" }, lookup);
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: "That name is taken." });
    expect(isActionRefusal(r)).toBe(true);
    expect(card(id)).toMatchObject({ decision: "pending", decided_by: null });
  });

  it("refuses a closed RFP and a role the act doesn't allow, before running", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    expect(await press(db, { ...maker, role: "viewer" }, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).where(eq(S.rfp_opportunities.rfp_id, rfp_id)).run();
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "rfp_closed" });
    expect(runs).toBe(0);
  });

  it("is a person's: an agent, a task or a routine never presses", async () => {
    const { db, rfp_id } = setup();
    const id = await minted(db, rfp_id);
    for (const via of ["mcp", "task", "routine"] as const) expect(await press(db, { ...maker, via }, { card_id: id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(runs).toBe(0);
  });

  it("leaves a card without running anything", async () => {
    const { db, rfp_id, card, events } = setup();
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "rejected" }, lookup)).toMatchObject({ ok: true });
    expect(card(id).decision).toBe("rejected");
    expect(events("proposed_change.rejected")).toHaveLength(1);
    expect(runs).toBe(0);
  });

  it("refuses a card that's gone, or an act that's no longer pressable", async () => {
    const { db, rfp_id } = setup();
    expect(await press(db, maker, { card_id: "nope", decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "stale_card" });
    const id = await minted(db, rfp_id);
    expect(await press(db, maker, { card_id: id, decision: "accepted" }, () => undefined)).toMatchObject({ ok: false, code: "stale_card" });
  });

  it("takes a text change through decideProposed, refusing an answer that moved (moved_on)", async () => {
    const { db, rfp_id } = setup();
    const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
    const words = { target_type: "response_item" as const, target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1 };
    const one = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ ...words, proposed_text: "We use role-based access control." }] }))[0];
    expect(await press(db, neil, { card_id: one.proposed_change_id, decision: "accepted", edits: { text: "We use role-based access control (RBAC)." } }, lookup)).toMatchObject({ ok: true, version: 2, target: { target_type: "response_item" } });

    const two = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ ...words, base_version: 2, current_version: 2, base_text: "x", proposed_text: "y" }] }))[0];
    const v2 = db.select().from(S.response_items).where(eq(S.response_items.version, 2)).get()!;
    expect(editResponse(db, { response_item_id: v2.response_item_id, response_text: "Edited on the page.", actor_id: "nikki.parker" }).ok).toBe(true);
    expect(await press(db, neil, { card_id: two.proposed_change_id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "moved_on" });
    // The review shows the newer words; a press that read them (#386 L2) saves on top, and one that read an older version still refuses.
    expect(await press(db, neil, { card_id: two.proposed_change_id, decision: "accepted", seen_version: 2 }, lookup)).toMatchObject({ ok: false, code: "moved_on" });
    expect(await press(db, neil, { card_id: two.proposed_change_id, decision: "accepted", seen_version: 3 }, lookup)).toMatchObject({ ok: true, version: 4 });
  });

  it("refuses a text change pressed against a version nobody saved (invalid_input), as the page does", async () => {
    const { db, rfp_id } = setup();
    const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
    const change = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1, proposed_text: "We use role-based access control." }] }))[0];
    expect(await press(db, neil, { card_id: change.proposed_change_id, decision: "accepted", seen_version: 9 }, lookup)).toEqual({ ok: false, code: "invalid_input", error: SEEN_UNKNOWN("answer"), message: SEEN_UNKNOWN("answer") });
    expect(db.select().from(S.proposed_changes).where(eq(S.proposed_changes.proposed_change_id, change.proposed_change_id)).get()!.decision).toBe("pending");
    expect(await press(db, neil, { card_id: change.proposed_change_id, decision: "accepted", seen_version: 1 }, lookup)).toMatchObject({ ok: true, version: 2 });
  });

  it("holds the owner rule on a press: a writer's change to someone else's entry refuses (not_allowed) until its owner or a super admin presses", async () => {
    const { db } = setup();
    const owner = db.insert(S.people).values({ name: "Joel Petersen" }).returning().get();
    const entry = db.insert(S.content_items).values({ content_type: "atomic_answer", title: "Recovery rates", content_text_or_reference: "We recover 31%.", origin: "responsive_export", content_hash: "r", owner_id: owner.person_id }).returning().get();
    const words = { target_type: "content_item" as const, target_id: entry.content_item_id, base_version: 1, base_text: "We recover 31%.", current_version: 1, proposed_text: "We recover 34%." };
    const sent = batch(db, propose(db, { rfp_id: null, source: "writer", actor_id: neil.actor_id, proposals: [words] }))[0];
    const refused = await press(db, neil, { card_id: sent.proposed_change_id, decision: "accepted" }, lookup);
    expect(refused).toMatchObject({ ok: false, code: "not_allowed" });
    expect(isActionRefusal(refused)).toBe(true);
    expect(db.select().from(S.content_items).where(eq(S.content_items.content_item_id, entry.content_item_id)).get()!.version).toBe(1);
    const joel: Principal = { ...neil, person_id: owner.person_id, actor_id: "joel.petersen" };
    expect(await press(db, joel, { card_id: sent.proposed_change_id, decision: "accepted" }, lookup)).toMatchObject({ ok: true, version: 2, target: { target_type: "content_item" } });
  });

  it("gives every refusal of a text change a code: words that can't be saved (invalid_input), an entry that's gone (stale_card)", async () => {
    const { db, rfp_id } = setup();
    const q = db.insert(S.requirements).values({ rfp_id, ordinal: 0, requirement_text: "Q", normalized_requirement: "q", category: "security", source_label: "4.01" }).returning().get();
    db.insert(S.response_items).values({ rfp_id, requirement_id: q.requirement_id, version: 1, response_text: "We use RBAC." }).run();
    const blank = batch(db, propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ target_type: "response_item", target_id: q.requirement_id, base_version: 1, base_text: "We use RBAC.", current_version: 1, proposed_text: " " }] }))[0];
    const r = await press(db, neil, { card_id: blank.proposed_change_id, decision: "accepted" }, lookup);
    expect(r).toMatchObject({ ok: false, code: "invalid_input", message: expect.stringMatching(/^An edit needs text/) });
    expect(isActionRefusal(r)).toBe(true);
    const gone = batch(db, propose(db, { rfp_id: null, source: "chat", actor_id: "joanna.neal", proposals: [{ target_type: "content_item", target_id: "no-such-entry", base_version: 1, base_text: "x", current_version: 1, proposed_text: "y" }] }))[0];
    expect(await press(db, neil, { card_id: gone.proposed_change_id, decision: "accepted" }, lookup)).toMatchObject({ ok: false, code: "stale_card", message: "That library entry is gone." });
  });
});

// WO-ask step 2: the do-card in the panel. What a card says, its one button, and whether this person may press it now.
describe("cardViews", () => {
  const final = defineAction({ ...rename, name: "test_final_act", class: "do", undo: "none", lasting: "The task keeps its new name." });
  /** The RFP's own page stands for a view here; the route names pages by `lib/ask/views`. */
  const titled = (path: string) => (/^\/rfps\/[^/]+$/.test(path) ? "Overview" : null);
  const views = (db: ReturnType<typeof setup>["db"], who: Principal, turns: string[]) => cardViews(db, who, turns, (name) => (name === final.name ? (final as unknown as ActionDef) : lookup(name)), titled);

  async function onTurn() {
    const { db, rfp_id } = setup();
    const convo = openConversation(db, joanna, { scope: "rfp", rfp_id });
    if (!convo.ok) throw new Error(convo.message);
    const turn = startTurn(db, joanna, { conversation_id: convo.conversation.conversation_id, message: [{ type: "text", text: "Rename the task" }], tier: "reasoning" });
    if (!turn.ok) throw new Error(turn.message);
    const on = { ...joanna, correlation_id: turn.turn_id, turn_id: turn.turn_id };
    const made = await mintCard(db, final, on, { rfp_id, task_id: "t1", title: "Call SGI's buyer" });
    if (!made.ok) throw new Error(made.message);
    return { db, rfp_id, turn_id: turn.turn_id, card_id: made.card_id };
  }

  it("draws the card its maker can press: the sentence it was made with, the act's title for its button, and what stays", async () => {
    const { db, rfp_id, turn_id, card_id } = await onTurn();
    expect(await views(db, joanna, [turn_id])).toEqual({
      [card_id]: {
        id: card_id,
        title: "Rename a task",
        says: 'Rename "Call the buyer" to "Call SGI\'s buyer"',
        undo: "none",
        lasting: "The task keeps its new name.",
        source: null,
        decision: "pending",
        held: null,
        lands_on: { href: `/rfps/${rfp_id}`, page: "Overview", rfp: "Cards" },
        records_as: "Joanna Neal",
        decided: null,
        stale: null,
        fresh: false,
        dismiss: true,
        replaced_by: null,
      },
    });
  });

  it("names no lasting consequence for an act Undo this turn reverses", async () => {
    const { db, rfp_id } = setup();
    const made = await mintCard(db, rename, { ...joanna, correlation_id: "turn-r" }, { rfp_id, task_id: "t1", title: "x" });
    if (!made.ok) throw new Error(made.message);
    expect((await views(db, joanna, ["turn-r"]))[made.card_id]).toMatchObject({ undo: "reversed", lasting: null, held: null });
  });

  it("says why someone else can't press it, until the conversation is shared", async () => {
    const { db, turn_id, card_id } = await onTurn();
    expect((await views(db, neil, [turn_id]))[card_id].held).toBe("That press didn't count: the card belongs to Joanna Neal. They can press it, or share the conversation with the RFP team.");
    db.update(S.ask_conversations).set({ shared_at: "2026-10-09T12:00:00.000Z" }).run();
    expect((await views(db, neil, [turn_id]))[card_id].held).toBeNull();
    expect((await views(db, { ...neil, role: "viewer" }, [turn_id]))[card_id].held).toBe("That change wasn't made: your role reads this but doesn't change it. A writer or a super admin can make it.");
  });

  it("names the card's maker from the roster, whatever their id looks like, and never shows an id", async () => {
    const { db, rfp_id } = setup();
    const made = await mintCard(db, rename, { ...joanna, actor_id: "joanna.neal-2" }, { rfp_id, task_id: "t1", title: "x" });
    if (!made.ok) throw new Error(made.message);
    const refused = async () => {
      const r = await press(db, neil, { card_id: made.card_id, decision: "accepted" }, lookup);
      return isActionRefusal(r) ? r.message : "";
    };
    expect(await refused()).toContain("the card belongs to the person who asked for it.");
    const person = db.insert(S.people).values({ name: "Joanna Neal" }).returning().get();
    db.insert(S.accounts).values({ person_id: person.person_id, actor_id: "joanna.neal-2", role: "writer" }).run();
    expect(await refused()).toContain("the card belongs to Joanna Neal.");
  });

  it("holds every card once Ask can't act, so no button presses into a refusal", async () => {
    const { db, turn_id, card_id } = await onTurn();
    vi.stubEnv("ASK_ACTS", "");
    expect((await views(db, joanna, [turn_id]))[card_id].held).toBe("That change wasn't made: Ask doesn't make changes here. Make it on the page, with its own button.");
  });

  it("says when the act is a super admin's or the RFP has closed since (oversight L1 on #384)", async () => {
    const { db, turn_id, card_id } = await onTurn();
    const admins = defineAction({ ...final, who: "super_admin" });
    expect((await cardViews(db, joanna, [turn_id], () => admins as unknown as ActionDef))[card_id].held).toBe("That change wasn't made: it's a super admin's to make. A super admin can make it on its page.");
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect((await views(db, joanna, [turn_id]))[card_id].held).toBe("Nothing on this RFP changes: it's closed (lost). A super admin can reopen an RFP that was closed by hand, from its details.");
  });

  it("keeps where a card's words came from when nobody at TSI wrote them, and says so (oversight L2 on #384)", async () => {
    const { db, rfp_id } = setup();
    const quoting = defineAction({ ...final, name: "test_quoting_act", preview: (i: { title: string }) => ({ says: `Mark the form "${i.title}" provided`, versions: {}, from: "buyer_file" as const }) });
    const made = await mintCard(db, quoting as unknown as ActionDef, { ...joanna, correlation_id: "turn-q" }, { rfp_id, task_id: "t1", title: "Exhibit B" });
    if (!made.ok) throw new Error(made.message);
    expect(made.from).toBe("buyer_file");
    expect((await cardViews(db, joanna, ["turn-q"], () => quoting as unknown as ActionDef))[made.card_id]).toMatchObject({ says: 'Mark the form "Exhibit B" provided', source: "an RFP's own files" });
  });

  it("shows a decided card as decided, with nothing to press", async () => {
    const { db, turn_id, card_id } = await onTurn();
    expect(await press(db, joanna, { card_id, decision: "rejected" }, (name) => (name === final.name ? (final as unknown as ActionDef) : undefined))).toMatchObject({ ok: true });
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ decision: "rejected", held: null });
  });

  it("reads only the cards the named turns made, never a text change, and nothing for no turns", async () => {
    const { db, rfp_id, turn_id, card_id } = await onTurn();
    await mintCard(db, rename, { ...joanna, correlation_id: "another-turn" }, { rfp_id, task_id: "t1", title: "y" });
    propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", batch_id: turn_id, proposals: [{ target_type: "content_item", target_id: "e1", base_version: 1, base_text: "x", current_version: 1, proposed_text: "y" }] });
    expect(Object.keys(await views(db, joanna, [turn_id]))).toEqual([card_id]);
    expect(await views(db, joanna, [])).toEqual({});
  });
});

describe("a card's states (audit B5)", () => {
  const final = defineAction({ ...rename, name: "test_final_act", class: "do", undo: "none", lasting: "The task keeps its new name." });
  /** The act whose task can go: its preview then can't be drawn, and says so in its own sentence. */
  let gone = false;
  const going = defineAction({
    ...final,
    name: "test_going_act",
    preview: (i: { task_id: string; title: string }) =>
      gone ? refuse("stale_card", "Nothing was changed: that task is gone. Add it again on Plan & assign.") : { says: `Rename "${task.title}" to "${i.title}"`, versions: { [`tasks:${i.task_id}`]: task.version } },
  });
  /** The act whose rules tighten after the card: the card's own input stops passing its check. */
  let tightened = false;
  const strict = defineAction({
    ...final,
    name: "test_strict_act",
    input: z.object({ rfp_id: z.string().min(1), task_id: z.string().min(1), title: z.string().refine(() => !tightened, { error: "Names are frozen." }) }),
  });
  const all: Record<string, ActionDef> = { ...defs, [final.name]: final as unknown as ActionDef, [going.name]: going as unknown as ActionDef, [strict.name]: strict as unknown as ActionDef };
  const look = (name: string) => all[name];
  const views = (db: ReturnType<typeof setup>["db"], who: Principal, turns: string[]) => cardViews(db, who, turns, look);
  beforeEach(() => {
    gone = false;
    tightened = false;
  });

  /** A card on a turn of Joanna's conversation, and Joanna on that turn as her press puts her. */
  async function onTurn(def: ActionDef = final as unknown as ActionDef) {
    const { db, rfp_id, card, events } = setup();
    const convo = openConversation(db, joanna, { scope: "rfp", rfp_id });
    if (!convo.ok) throw new Error(convo.message);
    const turn = startTurn(db, joanna, { conversation_id: convo.conversation.conversation_id, message: [{ type: "text", text: "Rename the task" }], tier: "reasoning" });
    if (!turn.ok) throw new Error(turn.message);
    const on = { ...joanna, correlation_id: turn.turn_id, turn_id: turn.turn_id };
    const made = await mintCard(db, def, on, { rfp_id, task_id: "t1", title: "Call SGI's buyer" });
    if (!made.ok) throw new Error(made.message);
    const share = () => db.update(S.ask_conversations).set({ shared_at: "2026-10-09T12:00:00.000Z" }).run();
    return { db, rfp_id, turn_id: turn.turn_id, card_id: made.card_id, on, card, events, share };
  }
  const message = (r: Awaited<ReturnType<typeof press>>) => (isActionRefusal(r) ? r.message : r.message);

  it("says a waiting card is stale once what it read moves on, in the sentence a press on it refuses with", async () => {
    const { db, turn_id, card_id, share } = await onTurn();
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ stale: null, fresh: false, dismiss: true });
    task.version = 2; // renamed on the page meanwhile
    const mine = (await views(db, joanna, [turn_id]))[card_id];
    expect(mine).toMatchObject({ stale: "Nothing was changed: the task changed after this card was made. Make a fresh card to act on it as it is now.", fresh: true, dismiss: true, held: null });
    expect(message(await press(db, joanna, { card_id, decision: "accepted" }, look))).toBe(mine.stale);

    // Someone she shared it with hears who can make a fresh one, and can't make it themselves.
    share();
    const theirs = (await views(db, neil, [turn_id]))[card_id];
    expect(theirs).toMatchObject({ stale: "Nothing was changed: the task changed after this card was made. Joanna Neal can make a fresh card.", fresh: false, dismiss: true });
    expect(message(await press(db, neil, { card_id, decision: "accepted" }, look))).toBe(theirs.stale);
    expect(await press(db, neil, { card_id, decision: "fresh" }, look)).toMatchObject({ ok: false, code: "not_allowed", message: "No fresh card was made: the card belongs to Joanna Neal. They can make a fresh card from it." });
    expect(runs).toBe(0);
  });

  it("says why an act that can't be drawn now is stale, in its own sentence, and offers no fresh card", async () => {
    const { db, turn_id, card_id, card } = await onTurn(going as unknown as ActionDef);
    gone = true;
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ stale: "Nothing was changed: that task is gone. Add it again on Plan & assign.", fresh: false, dismiss: true });
    expect(await press(db, joanna, { card_id, decision: "fresh" }, look)).toMatchObject({ ok: false, code: "moved_on", message: "Nothing was changed: that task is gone. Add it again on Plan & assign." });
    expect(card(card_id).decision).toBe("pending");
  });

  // Design audit on B5: the card's input is fixed, so a press, or a fresh card from it, would refuse the same way forever.
  it("says a card whose own input no longer passes is how things stand: no act button, no fresh card, its page named", async () => {
    const { db, turn_id, card_id, card } = await onTurn(strict as unknown as ActionDef);
    tightened = true;
    const said = "Nothing was changed: the act couldn't run as the card has it. Make the change on its page.";
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ stale: said, fresh: false, dismiss: true });
    expect(await press(db, joanna, { card_id, decision: "accepted" }, look)).toMatchObject({ ok: false, code: "stale_card", message: said });
    expect(await press(db, joanna, { card_id, decision: "fresh" }, look)).toMatchObject({ ok: false, code: "stale_card", message: said });
    expect(card(card_id).decision).toBe("pending");
    expect(runs).toBe(0);
  });

  it("makes a fresh card on the same turn with no model call, and closes the old one as replaced, never as dismissed", async () => {
    const { db, rfp_id, turn_id, card_id, card, events } = await onTurn();
    task.version = 2;
    const made = await press(db, joanna, { card_id, decision: "fresh" }, look);
    if (!made.ok) throw new Error(made.message);
    const fresh = made.card_id!;
    expect(made).toMatchObject({ message: 'Rename "Call the buyer" to "Call SGI\'s buyer"', refresh: [] });
    expect(card(card_id)).toMatchObject({ decision: "rejected", decided_by: "joanna.neal" });
    expect(card(fresh)).toMatchObject({ decision: "pending", batch_id: turn_id, created_by: "joanna.neal", action: "test_final_act", versions_read: { "tasks:t1": 2 }, rfp_id });
    expect(card(fresh).seal).toMatch(/^[0-9a-f]{64}$/);
    // On her turn, so Undo this turn and the conversation find it.
    expect(events("proposed_change.rejected")).toMatchObject([{ related_object_id: card_id, correlation_id: turn_id, metadata: { replaced_by: fresh, turn_id } }]);
    expect(events("proposed_change.proposed").find((e) => e.related_object_id === fresh)).toMatchObject({ correlation_id: turn_id, metadata: { turn_id } });
    expect(runs).toBe(0);

    const shown = await views(db, joanna, [turn_id]);
    expect(shown[card_id]).toMatchObject({ replaced_by: fresh, decided: null });
    expect(shown[fresh]).toMatchObject({ decision: "pending", stale: null, held: null });
    expect(await press(db, joanna, { card_id: fresh, decision: "accepted" }, look)).toMatchObject({ ok: true });
    // The old card is closed: it can't be pressed or made fresh again.
    expect(await press(db, joanna, { card_id, decision: "fresh" }, look)).toMatchObject({ ok: false, code: "stale_card" });

    // Nothing reads the replaced card as dismissed: Activity says it was replaced, Today's done list leaves it out.
    const rows = activityView(db, rfp_id).rows.filter((r) => r.related_object_id === card_id && r.event_type === "proposed_change.rejected");
    expect(rows.map((r) => r.label)).toEqual(["Replaced by a fresh card"]);
    expect(doneToday(db, "joanna.neal").map((d) => d.title)).not.toContain("Proposed change rejected");
    // Only the closed card's event is left out: another act that happens to carry the key stays on the list.
    const other = appendEvent(db, joanna, { event_type: "task.renamed", rfp_id, related_object_type: "task", related_object_id: "t1", metadata: { title: "Call the buyer", replaced_by: "elsewhere" } });
    expect(doneToday(db, "joanna.neal").map((d) => d.id)).toContain(other.event_id);
  });

  it("keeps the act's sentence as spoken on the press, and reads it back with who recorded it", async () => {
    const { db, turn_id, card_id, events } = await onTurn();
    const r = await press(db, joanna, { card_id, decision: "accepted" }, look);
    expect(r).toMatchObject({ ok: true, message: "Renamed to Call SGI's buyer." });
    expect(events("proposed_change.accepted")[0].metadata).toMatchObject({ said: "Renamed to Call SGI's buyer." });
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ decided: { line: "Renamed to Call SGI's buyer. Recorded by Joanna Neal.", ran: true }, stale: null, dismiss: false });
    // The same line for anyone reading it, whoever they are.
    expect((await views(db, neil, [turn_id]))[card_id].decided).toEqual({ line: "Renamed to Call SGI's buyer. Recorded by Joanna Neal.", ran: true });
  });

  it("names who dismissed a card, the same on the press and after it, and never an id", async () => {
    const { db, turn_id, card_id } = await onTurn();
    const r = await press(db, joanna, { card_id, decision: "rejected" }, look);
    expect(r).toMatchObject({ ok: true, message: "Dismissed by Joanna Neal. Nothing changed." });
    expect((await views(db, joanna, [turn_id]))[card_id].decided).toEqual({ line: "Dismissed by Joanna Neal. Nothing changed.", ran: false });

    const other = setup();
    const made = await mintCard(other.db, final, { ...joanna, actor_id: "joanna.neal-2", correlation_id: "turn-x" }, { rfp_id: other.rfp_id, task_id: "t1", title: "x" });
    if (!made.ok) throw new Error(made.message);
    await press(other.db, { ...joanna, actor_id: "joanna.neal-2" }, { card_id: made.card_id, decision: "rejected" }, look);
    expect((await views(other.db, joanna, ["turn-x"]))[made.card_id].decided?.line).toBe("Dismissed by someone. Nothing changed.");
  });

  it("says when Undo this turn took a pressed card back, and when it left a waiting one", async () => {
    const { db, rfp_id, turn_id, card_id, on, events } = await onTurn(rename as unknown as ActionDef);
    await press(db, joanna, { card_id, decision: "accepted" }, look);
    const [renamed] = events("task.renamed");
    expect(events("proposed_change.accepted")[0].metadata).toMatchObject({ wrote: [renamed.event_id] });
    // Undo this turn takes the rename back, as its reverser writes it.
    appendEvent(db, { ...joanna, correlation_id: "undo-1" }, { event_type: "task.renamed", rfp_id, related_object_type: "task", related_object_id: "t1", metadata: { reverses: renamed.event_id, reverses_type: "task.renamed", undoes_turn: turn_id } });
    expect((await views(db, joanna, [turn_id]))[card_id].decided).toEqual({ line: "Renamed to Call SGI's buyer. Recorded by Joanna Neal, undone by Joanna Neal.", ran: false });

    const waiting = await mintCard(db, rename, on, { rfp_id, task_id: "t1", title: "Call the buyer back" });
    if (!waiting.ok) throw new Error(waiting.message);
    leaveTurnCards(db, joanna, turn_id);
    expect((await views(db, joanna, [turn_id]))[waiting.card_id].decided).toEqual({ line: "Left when Joanna Neal undid this turn. Nothing changed.", ran: false });
  });

  it("writes nothing down as the act's for a press on someone else's turn, which their Undo never takes back", async () => {
    const { db, turn_id, card_id, share, events } = await onTurn();
    share();
    expect(await press(db, neil, { card_id, decision: "accepted" }, look)).toMatchObject({ ok: true });
    expect(events("proposed_change.accepted")[0].metadata).not.toHaveProperty("wrote");
    expect((await views(db, joanna, [turn_id]))[card_id].decided).toEqual({ line: "Renamed to Call SGI's buyer. Recorded by Neil Brooks.", ran: true });
  });

  it("lets nobody dismiss a card they can't press, and the maker dismiss one on an RFP closed since", async () => {
    const { db, turn_id, card_id } = await onTurn();
    expect((await views(db, neil, [turn_id]))[card_id]).toMatchObject({ dismiss: false, fresh: false });
    expect((await views(db, { ...joanna, role: "viewer" }, [turn_id]))[card_id].dismiss).toBe(false);
    db.update(S.rfp_opportunities).set({ lifecycle_state: "lost_closed" }).run();
    expect((await views(db, joanna, [turn_id]))[card_id]).toMatchObject({ held: expect.stringContaining("it's closed (lost)"), dismiss: true, stale: null });
    expect(await press(db, joanna, { card_id, decision: "rejected" }, look)).toMatchObject({ ok: true });
  });

  it("refuses a fresh press on proposed words: only an act's card is made fresh", async () => {
    const { db, rfp_id } = setup();
    const batch_id = propose(db, { rfp_id, source: "chat", actor_id: "joanna.neal", proposals: [{ target_type: "content_item", target_id: "e1", base_version: 1, base_text: "x", current_version: 1, proposed_text: "y" }] });
    expect(await press(db, joanna, { card_id: batch(db, batch_id)[0].proposed_change_id, decision: "fresh" }, look)).toMatchObject({ ok: false, code: "invalid_input" });
  });
});
