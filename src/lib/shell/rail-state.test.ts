import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDb } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { RAIL_CONVERSATIONS, shellState } from "./state";
import { teamViewer } from "@/lib/today/viewer";

// The rail's rows ride ShellState, so /api/shell's refresh after a move updates them.

const NIKKI = { actorId: "nikki.parker", role: "writer" as const };

function setup() {
  const db = openDb(":memory:");
  db.insert(S.rfp_opportunities).values({ rfp_name: "Denver Health", issuer_name: "Denver Health", lifecycle_state: "drafting", rfp_lead_id: NIKKI.actorId }).run();
  const convo = (title: string | null, updated_at: string, over: Partial<typeof S.ask_conversations.$inferInsert> = {}) =>
    db
      .insert(S.ask_conversations)
      .values({ person_id: "p-nikki", actor_id: NIKKI.actorId, scope: "across", title, updated_at, ...over })
      .returning()
      .get().conversation_id;
  return { db, convo };
}

afterEach(() => vi.unstubAllEnvs());

describe("the rail's rows in ShellState", () => {
  it("lists the person's RFPs whether or not Ask is on", () => {
    const { db } = setup();
    expect(shellState(db, "/today", teamViewer(), undefined, NIKKI).railRfps.map((r) => r.name)).toEqual(["Denver Health"]);
  });

  it("reads no conversations while Ask is off", () => {
    vi.stubEnv("ASK", "");
    const { db, convo } = setup();
    convo("Pricing language", "2026-10-12T10:00:00.000Z");
    expect(shellState(db, "/today", teamViewer(), undefined, NIKKI).railConversations).toEqual([]);
  });

  it("lists the person's last few conversations, pinned first, then newest, and nobody else's", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const { db, convo } = setup();
    convo("Oldest", "2026-10-01T10:00:00.000Z");
    const pinned = convo("Pinned long ago", "2026-09-01T10:00:00.000Z", { pinned_at: "2026-09-01T10:00:00.000Z" });
    convo("Third", "2026-10-10T10:00:00.000Z");
    convo(null, "2026-10-11T10:00:00.000Z");
    convo("Newest", "2026-10-12T10:00:00.000Z");
    convo("Someone else's", "2026-10-12T11:00:00.000Z", { actor_id: "neil.brooks", person_id: "p-neil" });
    const rows = shellState(db, "/today", teamViewer(), undefined, NIKKI).railConversations;
    expect(rows).toHaveLength(RAIL_CONVERSATIONS);
    expect(rows.map((r) => r.title)).toEqual(["Pinned long ago", "Newest", "A conversation", "Third"]);
    expect(rows[0]).toMatchObject({ id: pinned, waiting: false });
  });

  it("dots a conversation whose latest turn stopped with Needs you", () => {
    vi.stubEnv("ASK", "on");
    vi.stubEnv("CSP", "enforce");
    const { db, convo } = setup();
    const id = convo("Who owns SOC 2 answers?", "2026-10-12T10:00:00.000Z");
    db.insert(S.ask_turns)
      .values({ turn_id: "ask.nikki.t1", conversation_id: id, actor_id: NIKKI.actorId, ordinal: 0, status: "needs_you", tier: "reasoning", started_at: "2026-10-12T10:00:00.000Z" })
      .run();
    const state = shellState(db, "/today", teamViewer(), undefined, NIKKI);
    expect(state.railConversations).toEqual([{ id, title: "Who owns SOC 2 answers?", waiting: true }]);
    expect(state.askWaiting).toBe(id);
    db.update(S.ask_turns).set({ status: "done" }).where(eq(S.ask_turns.turn_id, "ask.nikki.t1")).run();
    expect(shellState(db, "/today", teamViewer(), undefined, NIKKI).railConversations[0].waiting).toBe(false);
  });
});
