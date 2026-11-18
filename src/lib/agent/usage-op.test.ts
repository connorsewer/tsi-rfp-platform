import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Principal } from "@/lib/actions/principal";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { openConversation, saveStep, endTurn, startTurn, type Part } from "@/lib/ask/store";
import { flagTurn } from "@/lib/ask/turn-flags";
import type { OpKind } from "./ops";
import { localAgent, runOp } from "./registry";

// D-231: a super admin's read of how the app is used, with Ask's open flags as eval stubs.

const gateway = {} as AiGateway;
const say = (text: string): Part[] => [{ type: "text", text }];
const joanna: Principal = { person_id: "p-joanna", actor_id: "joanna.neal", role: "writer", via: "button", correlation_id: "t" };

function seed() {
  const db = openDb(":memory:");
  for (const [name, actor_id, role] of [
    ["Connor Laughlin", "connor", "super_admin"],
    ["Joanna Neal", "joanna.neal", "writer"],
  ] as const) {
    const p = db.insert(S.people).values({ name }).returning().get();
    db.insert(S.accounts).values({ person_id: p.person_id, actor_id, role }).run();
  }
  const c = openConversation(db, joanna, { scope: "across", rfp_id: null, title: "Due dates" });
  if (!c.ok) throw new Error(c.message);
  const t = startTurn(db, joanna, { conversation_id: c.conversation.conversation_id, message: say("When is the Acme bid due?"), tier: "reasoning", context: { path: "/today" } });
  if (!("turn_id" in t)) throw new Error("no turn");
  saveStep(db, t.turn_id, 1, say("The secret answer text is March 3."));
  endTurn(db, t.turn_id, "done", null);
  flagTurn(db, joanna, t.turn_id, "It's due March 5.");
  const t2 = startTurn(db, joanna, { conversation_id: c.conversation.conversation_id, message: say("Who owns pricing?"), tier: "reasoning", context: { path: "/today" } });
  if (!("turn_id" in t2)) throw new Error("no turn");
  saveStep(db, t2.turn_id, 1, say("Neil does."));
  endTurn(db, t2.turn_id, "done", null);
  flagTurn(db, joanna, t2.turn_id, null);
  // A practice RFP's events are the tour's, not real use (D-132).
  db.insert(S.practice_rfps).values({ rfp_id: "rfp-practice", actor_id: "joanna.neal" }).run();
  recordEvent(db, { correlation_id: "c5", event_type: "rfp.details_edited", actor_type: "user", actor_id: "joanna.neal", rfp_id: "rfp-practice", metadata: {} });
  recordEvent(db, { correlation_id: "c6", event_type: "rfp.created", actor_type: "user", actor_id: "joanna.neal", rfp_id: "rfp-practice", metadata: {} });
  recordEvent(db, { correlation_id: "c1", event_type: "rfp.details_edited", actor_type: "user", actor_id: "joanna.neal", metadata: { via: "ask" } });
  recordEvent(db, { correlation_id: "c2", event_type: "rfp.details_edited", actor_type: "user", actor_id: "joanna.neal", metadata: {} });
  recordEvent(db, { correlation_id: "c3", event_type: "rfp.details_edited", actor_type: "integration", actor_id: "agent.connor", metadata: {} });
  recordEvent(db, { correlation_id: "c4", event_type: "rfp.details_edited", actor_type: "integration", actor_id: "crm.sync", metadata: {} });
  return { db, turn_id: t.turn_id };
}

const agentFor = (on_behalf_of: string) => ({ ...localAgent({ write: false, env: {} }), on_behalf_of, lanes: new Set<OpKind>(["read"]) });

describe("usage_summary (D-231)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives a super admin's key events by how they were done, the open flags with a stub, and no answer text", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const { db, turn_id } = seed();
    const r = (await runOp({ db, gateway, agent: agentFor("connor") }, "usage_summary", { days: 7 })) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a JSON result read field by field
    const edited = r.events.find((e: { event_type: string }) => e.event_type === "rfp.details_edited");
    expect(edited.total).toBe(3);
    expect(edited.by.agent).toBe(1);
    expect(edited.by.ask).toBe(1);
    expect(edited.by.button).toBe(1);
    expect(r.unused_event_types).not.toContain("rfp.details_edited");
    expect(r.unused_event_types).toContain("rfp.created");
    expect(r.ask.open_flags).toBe(2);
    const first = r.open_flags.find((f: { turn_id: string }) => f.turn_id === turn_id);
    expect(first.note).toMatchObject({ untrusted: true, text: "It's due March 5." });
    expect(first.stub?.stub).toBeTruthy();
    const ids = r.open_flags.map((f: { stub: { id: string } }) => f.stub.id);
    expect(new Set(ids).size).toBe(2);
    // R- numbers are the coordinator's: a stub's label never looks like one.
    expect(ids.every((id: string) => /^FLAG-\d+$/.test(id))).toBe(true);
    expect(JSON.stringify(r)).not.toContain("secret answer text");
    expect(JSON.stringify(r)).not.toContain("Joanna");
  });

  it("refuses anyone else's key", async () => {
    vi.stubEnv("SIGN_IN", "on");
    const { db } = seed();
    expect(await runOp({ db, gateway, agent: agentFor("joanna.neal") }, "usage_summary", {})).toMatchObject({ error: expect.stringContaining("super admin") });
  });
});
