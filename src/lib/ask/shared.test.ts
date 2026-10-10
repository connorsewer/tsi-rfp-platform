import { readdirSync, readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { deleteRfp } from "@/lib/rfp/delete";
import { shareConversation } from "./conversations";
import { pagesRead, sharedFor, sharedPart, sharedRead } from "./shared";
import { ASKED_AS, endTurn, forgetConversations, openConversation, prune, saveStep, startTurn, type Part } from "./store";

// R8b (D-190): who may read a shared conversation, and what their copy carries.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "button", correlation_id: "c" };
const neil: Principal = { ...joanna, person_id: "p-neil", actor_id: "neil.brooks" };
const vic: Principal = { ...joanna, person_id: "p-vic", actor_id: "vic.viewer", role: "viewer" };
const sam: Principal = { ...joanna, person_id: "p-sam", actor_id: "sam.admin", role: "super_admin" };
const say = (text: string): Part[] => [{ type: "text", text }];
const read = (path: string) => ({ type: "tool-page_read", toolCallId: `r-${path}`, state: "output-available", input: { path }, output: { ok: true, text: `secret page words from ${path}` } }) as unknown as Part;

function setup() {
  const db = openDb(":memory:");
  for (const [person_id, name] of [
    ["p-joanna", "Joanna Neal"],
    ["p-neil", "Neil Brooks"],
  ])
    db.insert(S.people).values({ person_id, name }).run();
  const rfp = (name: string) => db.insert(S.rfp_opportunities).values({ rfp_name: name, issuer_name: "Issuer", lifecycle_state: "drafting" }).returning().get().rfp_id;
  const a = rfp("Harbor County");
  const practice = rfp("My practice");
  db.insert(S.practice_rfps).values({ rfp_id: practice, actor_id: "joanna.neal" }).run();
  const open = (p: Principal = joanna, rfp_id: string | null = null) => {
    const c = openConversation(db, p, { scope: rfp_id ? "rfp" : "across", rfp_id, title: "Where it stands" });
    if (!c.ok) throw new Error(c.message);
    return c.conversation.conversation_id;
  };
  const turn = (conversation_id: string, path: string, p: Principal = joanna, message: Part[] = say("Where does it stand?")) => {
    const t = startTurn(db, p, { conversation_id, message, tier: "reasoning", context: { path } });
    if (!("turn_id" in t)) throw new Error("no turn");
    return t.turn_id;
  };
  const share = (id: string, p: Principal = joanna) => shareConversation(db, p, id, true);
  const events = (type: string) => db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, type as never)).all();
  return { db, a, practice, open, turn, share, events };
}

describe("who may read a shared conversation", () => {
  it("is a teammate who could see everything it read; its owner reads it as their own, never through here", () => {
    const s = setup();
    const c = s.open();
    endTurn(s.db, s.turn(c, `/rfps/${s.a}/plan`), "done", null);
    expect(sharedFor(s.db, neil, c)).toBeNull();
    expect(s.share(c)).toMatchObject({ ok: true, conversation: { shared_at: expect.any(String) } });
    expect(sharedFor(s.db, neil, c)).toMatchObject({ by: "Joanna Neal", conversation: { conversation_id: c } });
    expect(sharedFor(s.db, sam, c)?.by).toBe("Joanna Neal");
    expect(sharedFor(s.db, joanna, c)).toBeNull();
    expect(sharedFor(s.db, neil, "no-such-conversation")).toBeNull();
  });

  it("reads as missing once it's unshared", () => {
    const s = setup();
    const c = s.open();
    s.share(c);
    expect(sharedFor(s.db, neil, c)).not.toBeNull();
    expect(shareConversation(s.db, joanna, c, false)).toMatchObject({ ok: true, conversation: { shared_at: null } });
    expect(sharedFor(s.db, neil, c)).toBeNull();
  });

  it("keeps a page that shows more to some roles from anyone below the role it was read under", () => {
    const s = setup();
    // Read as a writer: the writer's RFP page.
    const w = s.open();
    s.turn(w, `/rfps/${s.a}`);
    s.share(w);
    expect(sharedFor(s.db, neil, w)).not.toBeNull();
    expect(sharedFor(s.db, vic, w)).toBeNull();
    // A super admin's read of System settings: no writer reads it.
    const sa = s.open(sam);
    s.turn(sa, "/settings/system", sam);
    s.share(sa, sam);
    expect(sharedFor(s.db, neil, sa)).toBeNull();
    expect(sharedFor(s.db, vic, sa)).toBeNull();
    expect(sharedFor(s.db, { ...neil, actor_id: "other.admin", role: "super_admin" }, sa)).not.toBeNull();
    // Org activity read by a super admin, pinned or read by a tool: the same.
    const act = s.open(sam);
    saveStep(s.db, s.turn(act, "/library", sam), 1, [read("/settings/system/activity")]);
    s.share(act, sam);
    expect(sharedFor(s.db, neil, act)).toBeNull();
  });

  it("opens a viewer's conversation to a viewer, and nothing role-shaped a writer read to a viewer", () => {
    const s = setup();
    const v = s.open(vic);
    s.turn(v, "/today", vic);
    s.share(v, vic);
    expect(sharedFor(s.db, { ...vic, actor_id: "other.viewer" }, v)).not.toBeNull();
    for (const path of ["/today", "/rfps", `/rfps/${s.a}`, "/people", "/settings", `/rfps/${s.a}/submission/debrief`]) {
      const c = s.open();
      s.turn(c, path);
      s.share(c);
      expect(sharedFor(s.db, vic, c), path).toBeNull();
      expect(sharedFor(s.db, neil, c), path).not.toBeNull();
    }
  });

  it("goes by the role the turn was asked under, so a sharer demoted since opens nothing they read above it", () => {
    const s = setup();
    const c = s.open(sam);
    s.turn(c, "/people", sam);
    // Sam is a writer now: what they read as a super admin still needs one.
    s.db.update(S.ask_conversations).set({ shared_at: new Date().toISOString() }).run();
    expect(sharedFor(s.db, neil, c)).toBeNull();
  });

  it("keeps a turn from before the role was kept to super admins, on a role-shaped page", () => {
    const s = setup();
    const c = s.open();
    const t = s.turn(c, "/people");
    s.db.update(S.ask_turns).set({ context: { path: "/people" } }).where(eq(S.ask_turns.turn_id, t)).run();
    s.share(c);
    expect(pagesRead([{ ...s.db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, t)).get()!, parts: [] }])).toEqual([{ path: "/people", asked_as: null }]);
    expect(sharedFor(s.db, neil, c)).toBeNull();
    expect(sharedFor(s.db, sam, c)).not.toBeNull();
  });

  it("finds the pages a conversation read in its context, pinned records, tool calls and the pages it was asked on", () => {
    const s = setup();
    const c = s.open();
    const item = { kind: "person", id: "p1", path: "/people", label: "Neil" };
    const t = s.turn(c, "/library", joanna, [...say("Who?"), { type: "data-context", data: { path: "/library/search" } } as Part, { type: "data-items", data: { items: [item] } } as unknown as Part]);
    saveStep(s.db, t, 1, [read("/settings")]);
    s.share(c);
    const row = s.db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, t)).get()!;
    expect(row.context).toMatchObject({ [ASKED_AS]: "writer" });
    const parts = s.db.select().from(S.ask_parts).where(eq(S.ask_parts.turn_id, t)).all();
    expect(pagesRead([{ ...row, parts }]).map((r) => r.path)).toEqual(expect.arrayContaining(["/library", "/library/search", "/people", "/settings"]));
    expect(sharedFor(s.db, vic, c)).toBeNull();
  });
});

describe("a conversation that touched a practice RFP", () => {
  it("is never shared: Share is refused and writes nothing", () => {
    const s = setup();
    const c = s.open();
    s.turn(c, `/rfps/${s.practice}/plan`);
    expect(s.share(c)).toMatchObject({ ok: false, message: "That conversation wasn't shared: it read your practice RFP. It stays yours." });
    expect(s.db.select().from(S.ask_conversations).get()?.shared_at).toBeNull();
    expect(s.events("ask.conversation_shared")).toEqual([]);
  });

  it("reads as missing even when shared_at is set some other way, or the practice RFP is only cited", () => {
    const s = setup();
    const c = s.open();
    s.turn(c, `/rfps/${s.practice}/plan`);
    s.db.update(S.ask_conversations).set({ shared_at: new Date().toISOString() }).run();
    expect(sharedFor(s.db, neil, c)).toBeNull();
    const cited = s.open();
    const t = s.turn(cited, "/library");
    saveStep(s.db, t, 1, [{ type: "data-cite", data: { ids: [s.practice] } } as unknown as Part]);
    s.db.update(S.ask_conversations).set({ shared_at: new Date().toISOString() }).where(eq(S.ask_conversations.conversation_id, cited)).run();
    expect(sharedFor(s.db, neil, cited)).toBeNull();
  });
});

describe("a conversation whose RFP went", () => {
  it("reads as missing once the RFP is deleted, through the app's own delete", () => {
    const s = setup();
    const c = s.open();
    s.turn(c, `/rfps/${s.a}/plan`);
    s.share(c);
    expect(sharedFor(s.db, neil, c)).not.toBeNull();
    expect(deleteRfp(s.db, { rfp_id: s.a, confirm: "delete", actor_id: "nikki.parker" }, null)).toMatchObject({ ok: true });
    expect(sharedFor(s.db, neil, c)).toBeNull();
  });

  it("reads as missing when a record it cited no longer resolves", () => {
    const s = setup();
    const c = s.open();
    saveStep(s.db, s.turn(c, "/library"), 1, [{ type: "data-cite", data: { ids: ["00000000-0000-4000-8000-000000000000"] } } as unknown as Part]);
    s.share(c);
    expect(sharedFor(s.db, neil, c)).toBeNull();
  });
});

describe("sharing and its record", () => {
  it("is its owner's alone: anyone else's press reads as missing and writes nothing", () => {
    const s = setup();
    const c = s.open();
    expect(shareConversation(s.db, neil, c, true)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(shareConversation(s.db, neil, c, false)).toMatchObject({ ok: false, code: "not_allowed" });
    expect(s.events("ask.conversation_shared")).toEqual([]);
  });

  it("is one event each way, the sharer's, naming only the conversation; pressing it again records nothing", () => {
    const s = setup();
    const c = s.open();
    s.share(c);
    const first = s.db.select().from(S.ask_conversations).get()!.shared_at;
    s.share(c);
    expect(s.db.select().from(S.ask_conversations).get()!.shared_at).toBe(first);
    shareConversation(s.db, joanna, c, false);
    shareConversation(s.db, joanna, c, false);
    for (const type of ["ask.conversation_shared", "ask.conversation_unshared"]) {
      const rows = s.events(type);
      expect(rows, type).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actor_id: "joanna.neal", related_object_type: "ask_conversation", related_object_id: c, rfp_id: null });
      expect(Object.keys(rows[0].metadata)).toEqual(["via"]);
    }
  });

  it("keeps a shared conversation past the 90 days, and erasure takes it with its owner", () => {
    const s = setup();
    const c = s.open();
    const t = s.turn(c, "/library");
    endTurn(s.db, t, "done", null);
    s.share(c);
    const later = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
    prune(s.db, later);
    expect(s.db.select().from(S.ask_turns).where(eq(S.ask_turns.turn_id, t)).get()).toBeDefined();
    expect(forgetConversations(s.db, "p-joanna")).toBe(1);
    expect(sharedFor(s.db, neil, c)).toBeNull();
  });
});

describe("the reader's copy", () => {
  function conversation() {
    const s = setup();
    const c = s.open();
    const item = { kind: "task", id: "t1", rfp_id: s.a, path: `/rfps/${s.a}/plan`, title: "Plan", label: "Gates", data: { secret: "pinned words" } };
    const asked: Part[] = [
      ...say("Who owns the gates?"),
      { type: "data-context", data: { path: `/rfps/${s.a}/plan`, rfp_id: s.a, title: "Plan", selection: "selected words" } } as unknown as Part,
      { type: "data-items", data: { items: [item] } } as unknown as Part,
      { type: "data-mentions", data: { people: [{ person_id: "p-neil", name: "Neil Brooks", email: "neil@example.com" }] } } as unknown as Part,
    ];
    const t = s.turn(c, `/rfps/${s.a}/plan`, joanna, asked);
    saveStep(s.db, t, 1, [
      { type: "step-start" } as Part,
      read(`/rfps/${s.a}/plan`),
      { type: "tool-file_read", toolCallId: "f1", state: "output-available", input: { file_id: "x" }, output: { ok: true, text: "the buyer's file words" } } as unknown as Part,
      { type: "tool-ask_show", toolCallId: "s1", state: "output-available", input: { secret: "input" }, output: { ok: true, block: { kind: "table", says: "A table" } } } as unknown as Part,
      { type: "tool-plan_task_rename", toolCallId: "a1", state: "output-available", input: { title: "x" }, output: { ok: true, card_id: "card-1", undo: "reversed" } } as unknown as Part,
      { type: "data-cite", data: { ids: [s.a] } } as unknown as Part,
      { type: "reasoning", text: "thinking" } as unknown as Part,
      { type: "text", text: "Neil owns them." } as Part,
    ]);
    endTurn(s.db, t, "done", null);
    // A turn stopped at the owner's allowance.
    endTurn(s.db, s.turn(c, `/rfps/${s.a}/plan`, joanna, say("Draft the cover letter.")), "over_allowance", "Over the weekly allowance");
    // A turn still running is its owner's to follow.
    s.turn(c, `/rfps/${s.a}/plan`, joanna, say("And the dates?"));
    s.share(c);
    return { ...s, c, t };
  }

  it("carries the words, drawn tables, citations and the work line's names, and nothing else", () => {
    const s = conversation();
    const shared = sharedFor(s.db, neil, s.c)!;
    const copy = sharedRead(s.db, neil, shared);
    expect(Object.keys(copy).sort()).toEqual(["cards", "changes", "conversation", "earlier", "read_from", "shared", "sources", "turns", "undo"]);
    expect(copy).toMatchObject({ cards: {}, changes: {}, undo: {}, read_from: null, shared: { by: "Joanna Neal" } });
    expect(Object.keys(copy.conversation).sort()).toEqual(["conversation_id", "marked_at", "rfp_id", "scope", "title", "updated_at"]);
    expect(copy.turns).toHaveLength(2);
    const [turn, stopped] = copy.turns;
    expect(stopped).toMatchObject({ status: "failed", note: null });
    expect(turn).not.toHaveProperty("spent_usd");
    expect(turn).not.toHaveProperty("wrote");
    expect(turn).not.toHaveProperty("context");
    const json = JSON.stringify(copy);
    for (const leak of ["pinned words", "selected words", "secret page words", "the buyer's file words", "neil@example.com", "card-1", "thinking", "secret", "data-items", "p-neil", "over_allowance", "allowance"]) expect(json, leak).not.toContain(leak);
    expect(turn.parts.map((p) => p.part)).toEqual([
      { type: "text", text: "Who owns the gates?" },
      { type: "data-context", data: { path: `/rfps/${s.a}/plan`, rfp_id: s.a } },
      { type: "data-mentions", data: { people: [{ name: "Neil Brooks" }] } },
      { type: "step-start" },
      { type: "tool-page_read", toolCallId: `r-/rfps/${s.a}/plan`, state: "output-available", input: {} },
      { type: "tool-file_read", toolCallId: "f1", state: "output-available", input: {} },
      { type: "tool-ask_show", toolCallId: "s1", state: "output-available", input: {}, output: { ok: true, block: { kind: "table", says: "A table" } } },
      { type: "tool-plan_task_rename", toolCallId: "a1", state: "output-available", input: {} },
      { type: "data-cite", data: { ids: [s.a], dropped: [] } },
      { type: "text", text: "Neil owns them." },
    ]);
    expect(copy.sources[s.a]).toMatchObject({ kind: "rfp", label: "Harbor County" });
  });

  it("says who a waiting card waits on, and nothing for one decided", () => {
    const s = conversation();
    const card = (decision: "pending" | "accepted") =>
      s.db
        .insert(S.proposed_changes)
        .values({ batch_id: s.t, rfp_id: s.a, source: "chat", target_type: "action", target_id: "t1", base_version: 1, base_text: "", current_version: 1, proposed_text: "x", created_by: "joanna.neal", decision })
        .run();
    card("accepted");
    expect(sharedRead(s.db, neil, sharedFor(s.db, neil, s.c)!).turns[0]).not.toHaveProperty("waiting");
    card("pending");
    expect(sharedRead(s.db, neil, sharedFor(s.db, neil, s.c)!).turns[0].waiting).toBe("Joanna Neal");
  });

  it("drops any part it doesn't name", () => {
    expect(sharedPart("user", { type: "data-items", data: { items: [] } } as unknown as Part)).toBeNull();
    expect(sharedPart("assistant", { type: "data-context", data: { path: "/x" } } as unknown as Part)).toBeNull();
    expect(sharedPart("assistant", { type: "reasoning", text: "x" } as unknown as Part)).toBeNull();
    expect(sharedPart("assistant", { type: "data-meter", data: {} } as unknown as Part)).toBeNull();
    expect(sharedPart("assistant", { type: "file", url: "x" } as unknown as Part)).toBeNull();
  });
});

describe("the views that show more to some roles than others", () => {
  it("all say so, so a shared conversation that read one goes by the role it was read under", () => {
    const dir = "src/lib/ask/views";
    const unflagged = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => [f, readFileSync(`${dir}/${f}`, "utf8")] as const)
      .filter(([, src]) => src.includes("route:"))
      .filter(([, src]) => /\b(p|principal|me|who|viewer)\.role\b|from "\.\/acts"|role (===|!==)/.test(src) && !src.includes("roleShaped: true"))
      .map(([f]) => f);
    expect(unflagged).toEqual([]);
  });
});
