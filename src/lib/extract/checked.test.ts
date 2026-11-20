import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAction, type ActionDef } from "@/lib/actions/define";
import type { Principal } from "@/lib/actions/principal";
import { REGISTRY } from "@/lib/actions/registry";
import { cardable, confirmable } from "@/lib/actions/cards";
import { endTurn, openConversation, startTurn } from "@/lib/ask/store";
import { undoTurn } from "@/lib/ask/undo";
import { openDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { draftedCheck } from "@/lib/draft/draft";
import { takeBackRun } from "@/lib/draft/take-back";
import { checkedRows } from "./checked";
import { touchedRequirementIds } from "./reread";

// D-523: a tick per row on the Plan page, kept only in the record, shared, and taken back only by Undo.
beforeEach(() => {
  vi.stubEnv("ASK", "on");
  vi.stubEnv("CSP", "enforce");
  vi.stubEnv("ASK_ACTS", "on");
});
afterEach(() => vi.unstubAllEnvs());

const NIKKI = { person_id: "p-nikki", actor_id: "nikki.parker", role: "writer" } as const;
const JOANA = { person_id: "p-joana", actor_id: "joana.neal", role: "writer" } as const;
const at = (who: typeof NIKKI | typeof JOANA, correlation_id: string): Principal => ({ ...who, via: "button", correlation_id });

function setup() {
  const db = openDb(":memory:");
  const rfp = db.insert(S.rfp_opportunities).values({ rfp_name: "Oregon RFP", issuer_name: "Oregon", lifecycle_state: "drafting" }).returning().get();
  const qs = [0, 1, 2].map((i) =>
    db.insert(S.requirements).values({ rfp_id: rfp.rfp_id, ordinal: i, source_label: `1.${i + 1}`, category: "security", kind: "question", requirement_text: `q${i}`, normalized_requirement: `q${i}` }).returning().get(),
  );
  return { db, rfp_id: rfp.rfp_id, qs };
}
type Setup = ReturnType<typeof setup>;

const tick = (s: Setup, p: Principal, ids: string[], checked = true) => runAction(REGISTRY.requirement_check as unknown as ActionDef, p, { rfp_id: s.rfp_id, requirement_ids: ids, checked }, { db: s.db });

function turnOf(s: Setup): Principal & { turn_id: string } {
  const base: Principal = { ...NIKKI, via: "ask", correlation_id: "ask.nikki" };
  const opened = openConversation(s.db, base, { scope: "rfp", rfp_id: s.rfp_id, title: "Requirements" });
  if (!opened.ok) throw new Error(opened.message);
  const started = startTurn(s.db, base, { conversation_id: opened.conversation.conversation_id, message: [{ type: "text", text: "Tick 1.1 and 1.2." }], tier: "fast" });
  if (!started.ok) throw new Error(started.message);
  endTurn(s.db, started.turn_id, "done");
  return { ...base, correlation_id: started.turn_id, turn_id: started.turn_id };
}

describe("requirement_check", () => {
  it("is a person's word: Ask offers it only on a card the person presses, and an outside agent never runs it", () => {
    const def = REGISTRY.requirement_check as ActionDef;
    expect(def.class).toBe("confirm");
    expect(confirmable(def)).toBe(true);
    expect(cardable(def)).toBe(false);
  });

  it("ticks rows for everyone, says who ticked, and takes a tick off", async () => {
    const s = setup();
    expect(await tick(s, at(NIKKI, "b-1"), [s.qs[0].requirement_id, s.qs[1].requirement_id])).toMatchObject({ ok: true, message: "Checked 2 rows." });
    const ticked = checkedRows(s.db, s.rfp_id);
    expect([...ticked.keys()].sort()).toEqual([s.qs[0].requirement_id, s.qs[1].requirement_id].sort());
    expect(ticked.get(s.qs[0].requirement_id)?.by).toBe("nikki.parker");
    expect(await tick(s, at(JOANA, "b-2"), [s.qs[0].requirement_id], false)).toMatchObject({ ok: true, message: "Took the check off 1 row." });
    expect([...checkedRows(s.db, s.rfp_id).keys()]).toEqual([s.qs[1].requirement_id]);
  });

  it("refuses a tick that changes nothing, and a row from another RFP", async () => {
    const s = setup();
    await tick(s, at(NIKKI, "b-1"), [s.qs[0].requirement_id]);
    expect(await tick(s, at(NIKKI, "b-2"), [s.qs[0].requirement_id])).toMatchObject({ ok: false });
    const other = setup();
    expect(await tick(s, at(NIKKI, "b-3"), [other.qs[0].requirement_id])).toMatchObject({ ok: false });
  });

  it("Undo this turn takes the ticks back, and leaves a tick someone changed since", async () => {
    const s = setup();
    const turn = turnOf(s);
    expect(await tick(s, turn, [s.qs[0].requirement_id, s.qs[1].requirement_id])).toMatchObject({ ok: true });
    // Joana takes the tick off 1.2 by hand after the turn, so Undo must leave 1.2 as she left it.
    await tick(s, at(JOANA, "b-9"), [s.qs[1].requirement_id], false);
    undoTurn(s.db, at(NIKKI, "b-10"), turn.turn_id);
    expect(checkedRows(s.db, s.rfp_id).size).toBe(0);
    const reversing = s.db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "requirement.checked")).all().filter((e) => (e.metadata as { reverses?: string }).reverses);
    expect(reversing.map((e) => e.related_object_id)).toEqual([s.qs[0].requirement_id]);
  });

  it("Undo leaves a tick someone took off and put back since (Code, 14 Nov)", async () => {
    const s = setup();
    const turn = turnOf(s);
    await tick(s, turn, [s.qs[0].requirement_id]);
    await tick(s, at(JOANA, "b-2"), [s.qs[0].requirement_id], false);
    await tick(s, at(JOANA, "b-3"), [s.qs[0].requirement_id]);
    undoTurn(s.db, at(NIKKI, "b-4"), turn.turn_id);
    expect(checkedRows(s.db, s.rfp_id).get(s.qs[0].requirement_id)?.by).toBe("joana.neal");
  });

  it("a ticked row is a person's work, so Read again keeps it", async () => {
    const s = setup();
    expect(touchedRequirementIds(s.db, s.rfp_id).has(s.qs[0].requirement_id)).toBe(false);
    await tick(s, at(NIKKI, "b-1"), [s.qs[0].requirement_id]);
    expect(touchedRequirementIds(s.db, s.rfp_id).has(s.qs[0].requirement_id)).toBe(true);
    // Taken off again, the row is free for Read again to replace.
    await tick(s, at(NIKKI, "b-2"), [s.qs[0].requirement_id], false);
    expect(touchedRequirementIds(s.db, s.rfp_id).has(s.qs[0].requirement_id)).toBe(false);
  });

  it("drafting and Take back this run leave the tick as it was", async () => {
    const s = setup();
    await tick(s, at(NIKKI, "b-1"), [s.qs[0].requirement_id]);
    const c = `autopilot-${s.rfp_id}-1`;
    s.db.insert(S.jobs).values({ kind: "drafting", rfp_id: s.rfp_id, correlation_id: c, status: "succeeded", payload: { autopilot: true }, finished_at: new Date().toISOString(), heartbeat_at: new Date().toISOString() }).run();
    for (const q of s.qs) {
      const text = "TSI encrypts data at rest.";
      const check = draftedCheck(s.db, q.requirement_id, text);
      const row = s.db.insert(S.response_items).values({ rfp_id: s.rfp_id, requirement_id: q.requirement_id, version: 1, response_text: text }).returning().get();
      recordEvent(s.db, { correlation_id: c, rfp_id: s.rfp_id, event_type: "response_item.drafted", actor_type: "system", actor_id: "draft.draftResponse", related_object_type: "response_item", related_object_id: row.response_item_id, metadata: { requirement_id: q.requirement_id, version: 1, ...check } });
      s.db.update(S.requirements).set({ status: "drafted" }).where(eq(S.requirements.requirement_id, q.requirement_id)).run();
    }
    const before = checkedRows(s.db, s.rfp_id);
    const took = takeBackRun(s.db, at(NIKKI, "b-2"), { rfp_id: s.rfp_id });
    expect(took, JSON.stringify(took)).toMatchObject({ ok: true });
    expect(checkedRows(s.db, s.rfp_id)).toEqual(before);
    expect([...before.keys()]).toEqual([s.qs[0].requirement_id]);
  });
});
