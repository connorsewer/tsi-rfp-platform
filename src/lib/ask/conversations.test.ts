import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { REFUSALS, sentence } from "@/lib/actions/refusals";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { deleteRfp } from "@/lib/rfp/delete";
import { rfpsIn } from "./conversation-rfps";
import { deleteConversation, findConversations, listConversations, PAGE, pinConversation, renameConversation } from "./conversations";
import { NOT_FOUND } from "./items";
import { endTurn, openConversation, prune, saveStep, startTurn, type Part } from "./store";
import { stillWriting } from "./undo";

// D-188: which RFPs a conversation touched, and the person's own list of conversations.

const joana: Principal = { person_id: "p-joana", actor_id: "joana.neal", role: "writer", via: "ask", correlation_id: "ask.joana.neal" };
const neil: Principal = { ...joana, person_id: "p-neil", actor_id: "neil.brooks" };
const vic: Principal = { ...joana, person_id: "p-vic", actor_id: "vic.viewer", role: "viewer" };
const say = (text: string): Part[] => [{ type: "text", text }];
const read = (path: string, ok = true) => ({ type: "tool-page_read", toolCallId: `r-${path}`, state: "output-available", input: { path }, output: { ok } }) as unknown as Part;

function setup() {
  const db = openDb(":memory:");
  const rfp = (name: string) => db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const a = rfp("Harbor County");
  const b = rfp("Riverbend");
  const practice = rfp("My practice");
  db.insert(S.practice_rfps).values({ rfp_id: practice, actor_id: "joana.neal" }).run();
  const open = (p: Principal, rfp_id: string | null, title: string) => {
    const c = openConversation(db, p, { scope: rfp_id ? "rfp" : "across", rfp_id, title });
    if (!c.ok) throw new Error(c.message);
    return c.conversation.conversation_id;
  };
  const turn = (p: Principal, conversation_id: string, message: Part[], context: Record<string, unknown> = {}) => {
    const t = startTurn(db, p, { conversation_id, message, tier: "reasoning", context });
    if (!("turn_id" in t)) throw new Error("no turn");
    return t.turn_id;
  };
  const links = (conversation_id: string) =>
    db
      .select({ rfp_id: S.ask_conversation_rfps.rfp_id })
      .from(S.ask_conversation_rfps)
      .where(eq(S.ask_conversation_rfps.conversation_id, conversation_id))
      .all()
      .map((r) => r.rfp_id)
      .sort();
  return { db, a, b, practice, open, turn, links };
}

describe("the RFPs a conversation touched", () => {
  it("links the message's RFP, an RFP page read, an act's RFP and an added record that read, each once", () => {
    const s = setup();
    const c = s.open(joana, null, "Across");
    const item = { kind: "task", id: "t1", rfp_id: s.b, path: `/rfps/${s.b}/plan`, title: "Plan", label: "Gates", data: {} };
    const t = s.turn(joana, c, [...say("Who owns it?"), { type: "data-items", data: { items: [item] } } as unknown as Part], { rfp_id: s.a });
    expect(s.links(c)).toEqual([s.a, s.b].sort());
    expect(saveStep(s.db, t, 1, [read(`/rfps/${s.a}/plan`), read(`/rfps/${s.b}/drafting?requirement=x`)])).toBe("saved");
    expect(s.links(c)).toEqual([s.a, s.b].sort());
  });

  it("never links a practice RFP, a missing one, a failed read, a forged added record or the RFPs list", () => {
    const s = setup();
    const c = s.open(joana, null, "Across");
    const forged = { kind: "task", id: "t1", rfp_id: s.a, path: `/rfps/${s.a}/plan`, title: null, label: null, says: NOT_FOUND };
    const t = s.turn(joana, c, [...say("Hm"), { type: "data-items", data: { items: [forged] } } as unknown as Part], { rfp_id: s.practice });
    saveStep(s.db, t, 1, [read("/rfps"), read(`/rfps/${s.b}/plan`, false), read("/rfps/00000000-0000-4000-8000-000000000000/plan"), read(`/rfps/${s.practice}/plan`)]);
    expect(s.links(c)).toEqual([]);
  });

  it("reads an act's RFP from what it took or returned, only when it went through", () => {
    const act = (output: unknown, input: unknown = {}) => ({ type: "tool-plan_task_add", state: "output-available", input, output });
    expect(rfpsIn([act({ ok: true, rfp_id: "11111111-1111-4111-8111-111111111111" })])).toEqual(["11111111-1111-4111-8111-111111111111"]);
    expect(rfpsIn([act({ ok: true }, { rfp_id: "22222222-2222-4222-8222-222222222222" })])).toEqual(["22222222-2222-4222-8222-222222222222"]);
    expect(rfpsIn([act({ ok: false, rfp_id: "11111111-1111-4111-8111-111111111111" })])).toEqual([]);
    expect(rfpsIn([{ type: "tool-plan_task_add", state: "input-available", input: { rfp_id: "22222222-2222-4222-8222-222222222222" } }])).toEqual([]);
  });

  it("goes with the RFP, and with the conversation", () => {
    const s = setup();
    const c = s.open(joana, null, "Across");
    s.turn(joana, c, say("Hi"), { rfp_id: s.b });
    expect(s.links(c)).toEqual([s.b]);
    expect(deleteRfp(s.db, { rfp_id: s.b, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    expect(s.links(c)).toEqual([]);
    s.turn(joana, s.open(joana, null, "Two"), say("Hi"), { rfp_id: s.a });
    const before = s.db.select().from(S.ask_conversation_rfps).all().length;
    const gone = s.db.select().from(S.ask_conversations).all().find((x) => x.title === "Two")!.conversation_id;
    s.db.delete(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, gone)).run();
    expect(s.db.select().from(S.ask_conversation_rfps).all().length).toBe(before - 1);
  });
});

describe("Conversations", () => {
  it("This RFP is the person's conversations opened on it or touching it; Pinned and Recent are theirs alone", () => {
    const s = setup();
    const onA = s.open(joana, s.a, "Opened on Harbor");
    const touched = s.open(joana, null, "Read Harbor from Today");
    s.turn(joana, touched, say("Hi"), { rfp_id: s.a });
    const other = s.open(joana, s.b, "Riverbend only");
    s.open(neil, s.a, "Neil's");
    const view = (v: "rfp" | "pinned" | "recent", rfp_id?: string) => listConversations(s.db, joana, { view: v, rfp_id }).conversations.map((c) => c.title).sort();
    expect(view("rfp", s.a)).toEqual(["Opened on Harbor", "Read Harbor from Today"]);
    expect(view("rfp")).toEqual([]);
    expect(view("recent")).toEqual(["Opened on Harbor", "Read Harbor from Today", "Riverbend only"]);
    expect(view("pinned")).toEqual([]);
    pinConversation(s.db, joana, other, true);
    expect(view("pinned")).toEqual(["Riverbend only"]);
    const row = listConversations(s.db, joana, { view: "rfp", rfp_id: s.a }).conversations.find((c) => c.conversation_id === onA)!;
    expect(row.rfps).toEqual(["Harbor County"]);
  });

  it("names the RFPs a row touched, leaving out a practice one", () => {
    const s = setup();
    const c = s.open(joana, s.practice, "Practising");
    s.turn(joana, c, say("Hi"), { rfp_id: s.a });
    expect(listConversations(s.db, joana, { view: "recent" }).conversations[0].rfps).toEqual(["Harbor County"]);
  });

  it("pages Recent by the last row's time, not by offset", () => {
    const s = setup();
    for (let i = 0; i < PAGE + 2; i++) {
      const id = s.open(joana, null, `C${i}`);
      s.db.update(S.ask_conversations).set({ updated_at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString() }).where(eq(S.ask_conversations.conversation_id, id)).run();
    }
    const first = listConversations(s.db, joana, { view: "recent" });
    expect(first.conversations).toHaveLength(PAGE);
    expect(first.more).toBe(true);
    const next = listConversations(s.db, joana, { view: "recent", before: first.conversations.at(-1)!.updated_at });
    expect(next.conversations.map((c) => c.title)).toEqual(["C1", "C0"]);
    expect(next.more).toBe(false);
  });

  // A bare time is how a list left open across the deploy still asks (above); the list itself now sends time and id.
  it("pages past conversations touched in the same millisecond at a page's edge, each once", () => {
    const place = (c: { updated_at: string; conversation_id: string }) => `${c.updated_at}|${c.conversation_id}`;
    // Rows by their place newest first (0 = newest); the rows named share one time.
    const all = (tied: number[]) => {
      const s = setup();
      const n = PAGE + 3;
      for (let j = 0; j < n; j++) {
        const id = s.open(joana, null, `C${j}`);
        const at = tied.includes(j) ? Date.UTC(2026, 9, 1, 0, n - tied[0]) : Date.UTC(2026, 9, 1, 0, n - j);
        s.db.update(S.ask_conversations).set({ updated_at: new Date(at).toISOString() }).where(eq(S.ask_conversations.conversation_id, id)).run();
      }
      const seen: string[] = [];
      let page = listConversations(s.db, joana, { view: "recent" });
      seen.push(...page.conversations.map((c) => c.title!));
      while (page.more) {
        page = listConversations(s.db, joana, { view: "recent", before: place(page.conversations.at(-1)!) });
        seen.push(...page.conversations.map((c) => c.title!));
      }
      return { seen, n };
    };
    // Two on either side of the edge.
    const edge = all([PAGE - 1, PAGE]);
    expect([...edge.seen].sort()).toEqual(Array.from({ length: edge.n }, (_, j) => `C${j}`).sort());
    expect(new Set(edge.seen).size).toBe(edge.n);
    // Both past the edge share the time of the full page's last row.
    const three = all([PAGE - 1, PAGE, PAGE + 1]);
    expect([...three.seen].sort()).toEqual(Array.from({ length: three.n }, (_, j) => `C${j}`).sort());
    expect(new Set(three.seen).size).toBe(three.n);
  });

  it("says why each delete would wait for a whole page as it does for one alone", () => {
    // The rule as it was, one conversation at a time: the oracle for the page's three reads.
    const heldBy = (db: typeof s.db, conversation_id: string) => {
      const turns = db.select({ turn_id: S.ask_turns.turn_id, status: S.ask_turns.status }).from(S.ask_turns).where(eq(S.ask_turns.conversation_id, conversation_id)).all();
      if (turns.some((t) => t.status === "running" || stillWriting(db, t.turn_id))) return "running";
      const card = turns.find((t) => db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, t.turn_id)).all().some((p) => p.decision === "pending"));
      return card ? "card" : null;
    };
    const s = setup();
    const now = new Date().toISOString();
    const running = s.open(joana, null, "Running");
    s.turn(joana, running, say("Go"));
    const writing = s.open(joana, null, "Writing");
    const w = s.turn(joana, writing, say("Draft all"));
    endTurn(s.db, w, "done");
    s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.a, correlation_id: "d-1", status: "running", payload: { spend_owner: "joana.neal", via: "ask", turn_id: w }, started_at: now, heartbeat_at: now }).run();
    const carded = s.open(joana, null, "Card");
    const c1 = s.turn(joana, carded, say("Change it"));
    endTurn(s.db, c1, "done");
    endTurn(s.db, s.turn(joana, carded, say("And after")), "done");
    s.db.insert(S.proposed_changes).values({ source: "chat", batch_id: c1, target_type: "response_item", target_id: "r1", base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: "joana.neal" }).run();
    const decided = s.open(joana, null, "Decided");
    const d1 = s.turn(joana, decided, say("Change it"));
    endTurn(s.db, d1, "done");
    s.db.insert(S.proposed_changes).values({ source: "chat", batch_id: d1, target_type: "response_item", target_id: "r2", base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "rejected", created_by: "joana.neal" }).run();
    const quiet = s.open(joana, null, "Quiet");
    s.open(joana, null, "Empty");
    endTurn(s.db, s.turn(joana, quiet, say("Hi")), "done");
    const rows = listConversations(s.db, joana, { view: "recent" }).conversations;
    expect(rows).toHaveLength(6);
    for (const r of rows) expect(r.held, r.title!).toBe(heldBy(s.db, r.conversation_id));
    expect(Object.fromEntries(rows.map((r) => [r.title, r.held]))).toEqual({ Running: "running", Writing: "running", Card: "card", Decided: null, Quiet: null, Empty: null });
  });

  it("finds by title or by a question asked, the person's own only, with % and _ taken literally", () => {
    const s = setup();
    const c = s.open(joana, null, "Insurance limits");
    s.turn(joana, c, say("What is our 100% uptime_claim?"));
    s.turn(joana, s.open(joana, null, "Pricing"), say("How do we price it?"));
    s.turn(neil, s.open(neil, null, "Insurance for Neil"), say("uptime"));
    expect(findConversations(s.db, joana, "insurance").map((r) => r.title)).toEqual(["Insurance limits"]);
    const byQuestion = findConversations(s.db, joana, "UPTIME_claim");
    expect(byQuestion.map((r) => r.title)).toEqual(["Insurance limits"]);
    expect(byQuestion[0].matched).toBe("What is our 100% uptime_claim?");
    expect(findConversations(s.db, joana, "100%").map((r) => r.title)).toEqual(["Insurance limits"]);
    expect(findConversations(s.db, joana, "_")).toHaveLength(1);
    expect(findConversations(s.db, joana, "%")).toHaveLength(1);
    expect(findConversations(s.db, joana, "   ")).toEqual([]);
  });

  it("renames to 1 to 80 characters, trimmed, and never anyone else's", () => {
    const s = setup();
    const c = s.open(joana, null, "Old");
    expect(renameConversation(s.db, joana, c, "  New   name ")).toMatchObject({ ok: true, conversation: { title: "New name" } });
    expect(renameConversation(s.db, joana, c, "  ")).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_title()) });
    expect(renameConversation(s.db, joana, c, "x".repeat(81))).toMatchObject({ ok: false });
    expect(renameConversation(s.db, neil, c, "Mine now")).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_missing()) });
    expect(pinConversation(s.db, neil, c, true)).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_missing()) });
    expect(deleteConversation(s.db, neil, c)).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_missing()) });
    expect(s.db.select().from(S.ask_conversations).where(eq(S.ask_conversations.conversation_id, c)).get()?.title).toBe("New name");
  });

  it("lets a viewer rename, pin and delete their own", () => {
    const s = setup();
    const c = s.open(vic, null, "Viewer's");
    expect(renameConversation(s.db, vic, c, "Mine")).toMatchObject({ ok: true });
    expect(pinConversation(s.db, vic, c, true)).toMatchObject({ ok: true });
    expect(deleteConversation(s.db, vic, c)).toEqual({ ok: true });
  });

  it("deletes the words and keeps the record of work; waits while Ask works in it or a card from it waits", () => {
    const s = setup();
    const c = s.open(joana, s.a, "Doomed");
    const t = s.turn(joana, c, say("Do it"));
    expect(deleteConversation(s.db, joana, c)).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_running()) });
    expect(listConversations(s.db, joana, { view: "recent" }).conversations[0].held).toBe("running");
    endTurn(s.db, t, "done");
    // A background run the turn started is Ask still working.
    const now = new Date().toISOString();
    const job = s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.a, correlation_id: "d-1", status: "running", payload: { spend_owner: "joana.neal", via: "ask", turn_id: t }, started_at: now, heartbeat_at: now }).returning().get();
    expect(deleteConversation(s.db, joana, c)).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_running()) });
    s.db.update(S.jobs).set({ status: "succeeded", finished_at: now }).where(eq(S.jobs.job_id, job.job_id)).run();
    const card = s.db
      .insert(S.proposed_changes)
      .values({ source: "chat", batch_id: t, target_type: "response_item", target_id: "r1", base_version: 1, base_text: "Old.", current_version: 1, proposed_text: "New.", decision: "pending", created_by: "joana.neal" })
      .returning()
      .get();
    expect(listConversations(s.db, joana, { view: "recent" }).conversations[0].held).toBe("card");
    expect(deleteConversation(s.db, joana, c)).toMatchObject({ ok: false, message: sentence(REFUSALS.conversation_card_waiting()) });
    s.db.update(S.proposed_changes).set({ decision: "rejected" }).where(eq(S.proposed_changes.proposed_change_id, card.proposed_change_id)).run();
    recordEvent(s.db, { correlation_id: t, event_type: "task.added", actor_type: "user", actor_id: "joana.neal", metadata: { title: "kept" } });
    expect(deleteConversation(s.db, joana, c)).toEqual({ ok: true });
    expect(s.db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, t)).all()).toEqual([]);
    expect(s.db.select().from(S.ask_parts).where(eq(S.ask_parts.turn_id, t)).all()).toEqual([]);
    expect(s.db.select().from(S.proposed_changes).where(eq(S.proposed_changes.batch_id, t)).all()).toHaveLength(1);
    expect(s.db.select().from(S.workflow_events).where(eq(S.workflow_events.correlation_id, t)).all()).toHaveLength(1);
  });

  it("keeps a pinned conversation past the 90 days", () => {
    const s = setup();
    const c = s.open(joana, null, "Keep");
    s.db.update(S.ask_conversations).set({ created_at: "2026-01-01T00:00:00.000Z" }).where(eq(S.ask_conversations.conversation_id, c)).run();
    pinConversation(s.db, joana, c, true);
    prune(s.db, new Date("2026-10-10T00:00:00.000Z"));
    expect(listConversations(s.db, joana, { view: "pinned" }).conversations).toHaveLength(1);
  });
});
