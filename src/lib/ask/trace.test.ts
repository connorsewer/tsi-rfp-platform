import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Principal } from "@/lib/actions/principal";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { endTurn, openConversation, saveStep, startTurn, type Part } from "./store";
import { askTrace } from "./trace";
import { readView } from "./views";
import { systemView } from "./views/system";

// WO-ask step 1 item 6: a super admin's trace of Ask, tools, cost and outcome, never words.

const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "ask", correlation_id: "ask.joanna.neal" };
const neil: Principal = { ...joanna, person_id: "p-neil", actor_id: "neil.brooks" };
const connor: Principal = { ...joanna, person_id: "p-connor", actor_id: "connor.laughlin", role: "super_admin" };

// Thursday: the week started on Monday the 5th, Chicago time.
const NOW = new Date("2026-10-08T17:00:00.000Z");
const at = (iso: string) => new Date(iso);

const tool = (name: string, input: Record<string, unknown>, output: Record<string, unknown> | null): Part =>
  (output ? { type: `tool-${name}`, toolCallId: `c-${name}-${JSON.stringify(input).length}`, state: "output-available", input, output } : { type: `tool-${name}`, toolCallId: `c-${name}`, state: "output-error", input, errorText: "The call timed out." }) as Part;

function asked(db: Db, who: Principal, conversation_id: string, text: string, now: Date, path = "/rfps/x/drafting?search=retention") {
  const started = startTurn(db, who, { conversation_id, message: [{ type: "text", text }], tier: "reasoning", context: { path, selection: "Selected words from the page" }, now });
  if (!started.ok) throw new Error(started.message);
  return started.turn_id;
}

const charge = (db: Db, turn_id: string, cost_usd: number, owner: string, status: "ok" | "refused_ceiling" = "ok") =>
  db.insert(S.ai_runs).values({ correlation_id: turn_id, task_id: "AI-TASK-035", task_version: "1", kind: "generate", provider: "openai", model_id: "gpt-6-sol", prompt_hash: "h", schema_version: "1", status, cost_usd, spend_owner: owner, via: "ask" }).run();

function seed() {
  const db = openDb(":memory:");
  db.insert(S.people).values([{ person_id: "p-joanna", name: "Joanna Neal" }, { person_id: "p-neil", name: "Neil Brooks" }]).run();
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Cedar Plains collections", issuer_name: "Cedar Plains Health System", lifecycle_state: "drafting" }).returning().get();
  const open = (who: Principal, rfp_id: string | null) => {
    const c = openConversation(db, who, rfp_id ? { scope: "rfp", rfp_id } : { scope: "across" });
    if (!c.ok) throw new Error(c.message);
    return c.conversation.conversation_id;
  };
  const mine = open(joanna, rfp.rfp_id);
  const across = open(neil, null);
  const shared = open(neil, rfp.rfp_id);
  db.update(S.ask_conversations).set({ shared_at: NOW.toISOString() }).where(eq(S.ask_conversations.conversation_id, shared)).run();

  // Last week's turn is outside the trace.
  const old = asked(db, joanna, mine, "An old question about pricing", at("2026-10-02T15:00:00.000Z"));
  endTurn(db, old, "done", null, at("2026-10-02T15:00:10.000Z"));
  charge(db, old, 0.5, "joanna.neal");

  const read = asked(db, joanna, mine, "Which answers mention retention?", at("2026-10-07T15:00:00.000Z"), `/rfps/${rfp.rfp_id}/drafting?search=retention`);
  saveStep(db, read, 1, [tool("page_read", { path: "/rfps/x/drafting" }, { ok: true, page: "Drafting" }), tool("app_search", { query: "retention schedule" }, { ok: true, results: [] })], at("2026-10-07T15:00:02.000Z"));
  saveStep(db, read, 2, [tool("page_read", { path: "/rfps/x/plan" }, { ok: false, error: "There's no page there.", fix: "Read /rfps/x" }), { type: "text", text: "Two answers mention the retention schedule." } as Part], at("2026-10-07T15:00:04.000Z"));
  endTurn(db, read, "done", null, at("2026-10-07T15:00:05.000Z"));
  charge(db, read, 0.0123, "joanna.neal");
  charge(db, read, 0.0002, "joanna.neal");
  charge(db, read, 9, "joanna.neal", "refused_ceiling");

  const broke = asked(db, neil, across, "What did we bid in Denver?", at("2026-10-08T14:00:00.000Z"), "/insights");
  saveStep(db, broke, 1, [tool("library_search", { query: "Denver bid price" }, null)], at("2026-10-08T14:00:02.000Z"));
  endTurn(db, broke, "failed", "The model didn't answer.", at("2026-10-08T14:00:03.000Z"));
  charge(db, broke, 0.004, "neil.brooks");

  const told = asked(db, neil, shared, "Brief the team on Cedar Plains", at("2026-10-08T16:00:00.000Z"), `/rfps/${rfp.rfp_id}`);
  endTurn(db, told, "done", null, at("2026-10-08T16:00:09.000Z"));

  return { db, rfp_id: rfp.rfp_id, read, broke, told };
}

afterEach(() => vi.useRealTimers());

describe("Ask's trace", () => {
  it("lists this week's turns newest first: whose, where, tools and failures, steps, cost and how each ended", async () => {
    const { db, rfp_id, read, broke, told } = seed();
    const trace = await askTrace(db, { now: NOW });
    expect(trace).toMatchObject({ turns: 3, by_status: { done: 2, failed: 1 }, usd: 0.0165 });
    expect(trace.latest.map((t) => t.turn_id)).toEqual([told, broke, read]);
    const [, failed, done] = trace.latest;
    expect(done).toMatchObject({
      person: "Joanna Neal",
      rfp: { rfp_id, rfp_name: "Cedar Plains collections", issuer_name: "Cedar Plains Health System" },
      path: `/rfps/${rfp_id}/drafting`,
      status: "done",
      steps: 2,
      cost_usd: 0.0125,
      question: null,
      tools: [
        { tool: "page_read", calls: 2, failed: 1 },
        { tool: "app_search", calls: 1, failed: 0 },
      ],
    });
    expect(failed).toMatchObject({ person: "Neil Brooks", rfp: null, path: "/insights", status: "failed", note: "The model didn't answer.", tools: [{ tool: "library_search", calls: 1, failed: 1 }] });
  });

  it("holds no words: no question, answer, tool input or output, selection or search, unless the conversation was shared", async () => {
    const { db } = seed();
    const trace = await askTrace(db, { now: NOW });
    const text = JSON.stringify(trace);
    for (const words of ["Which answers mention retention", "Two answers mention", "retention schedule", "Denver bid price", "There's no page there", "Selected words", "search=", "What did we bid"]) expect(text).not.toContain(words);
    expect(trace.latest[0].question).toBe("Brief the team on Cedar Plains");
  });

  it("names the person who asked each turn, by their account, even in someone else's conversation", async () => {
    const { db } = seed();
    db.insert(S.people).values({ person_id: "p-connor", name: "Connor Laughlin" }).run();
    db.insert(S.accounts).values({ person_id: "p-connor", actor_id: "connor.laughlin", role: "super_admin" }).run();
    const before = await askTrace(db, { now: NOW });
    const turn = before.latest.find((t) => t.person === "Joanna Neal")!;
    db.update(S.ask_turns).set({ actor_id: "connor.laughlin" }).where(eq(S.ask_turns.turn_id, turn.turn_id)).run();
    const after = await askTrace(db, { now: NOW });
    expect(after.latest.find((t) => t.turn_id === turn.turn_id)?.person).toBe("Connor Laughlin");
    // Without an account, the actor's id still reads as a name, never the owner's.
    db.update(S.ask_turns).set({ actor_id: "pat.rivera" }).where(eq(S.ask_turns.turn_id, turn.turn_id)).run();
    expect((await askTrace(db, { now: NOW })).latest.find((t) => t.turn_id === turn.turn_id)?.person).toBe("Pat Rivera");
  });

  it("is in System's view for a super admin, and for nobody else", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    const { db } = seed();
    const as = async (who: Principal) => {
      const r = await readView(db, who, "/settings/system", [systemView]);
      if (!r.ok) throw new Error(r.message);
      return (r.data as { ask_trace: unknown }).ask_trace;
    };
    expect(await as(joanna)).toBe("super_admin_only");
    expect(await as({ ...joanna, role: "viewer" })).toBe("super_admin_only");
    const trace = (await as(connor)) as { turns: number; latest: Array<{ person: string; tools: unknown[] }> };
    expect(trace.turns).toBeGreaterThan(0);
    expect(trace.latest.every((t) => t.person && Array.isArray(t.tools))).toBe(true);
  });
});
