import { describe, expect, it, vi } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import * as S from "@/lib/domain/schema";
import { activityView } from "./activity-view";
import { actorKinds, actorLabel, pressedProposals, whoActed, whoActedOn } from "./actor-kind";
import { filtersFrom, orgActivity } from "./org-activity";

function rfpWith(n: number): { db: Db; rfp_id: string } {
  const db = openDb(":memory:");
  const rfp_id = db.insert(S.rfp_opportunities).values({ rfp_name: "Harbor", issuer_name: "Harbor County" }).returning().get().rfp_id;
  for (let i = 0; i < n; i++) {
    const actor_id = ["nikki.parker", "agent.bid-assistant", "crm.sync", "chain.ocr"][i % 4];
    recordEvent(db, { correlation_id: `c${i % 7}`, rfp_id, event_type: i % 5 === 0 ? "proposed_change.proposed" : "rfp.details_edited", actor_id, metadata: {} });
  }
  return { db, rfp_id };
}

function queries(db: Db, read: () => unknown): number {
  const spy = vi.spyOn(db.$client, "prepare");
  read();
  const n = spy.mock.calls.length;
  spy.mockRestore();
  return n;
}

describe("who acted, as every page says it (D-447)", () => {
  it("reads Activity in the same number of queries for 50 events as for 500", () => {
    const small = rfpWith(50);
    const large = rfpWith(500);
    expect(queries(large.db, () => activityView(large.db, large.rfp_id))).toBe(queries(small.db, () => activityView(small.db, small.rfp_id)));
    const f = filtersFrom({});
    expect(queries(large.db, () => orgActivity(large.db, f))).toBe(queries(small.db, () => orgActivity(small.db, f)));
  });

  it("names the person a press started Signet's proposal for, and leaves any other proposal Signet's", () => {
    const db = openDb(":memory:");
    const roster = new Map([["nikki.parker", "Nikki Parker"]]);
    const chat = recordEvent(db, { correlation_id: "ask.nikki.parker.t1", rfp_id: null, event_type: "proposed_change.proposed", actor_id: "nikki.parker", metadata: { source: "chat" } });
    const own = recordEvent(db, { correlation_id: "batch-2", rfp_id: null, event_type: "rfp.details_edited", actor_id: "nikki.parker" });
    const after = recordEvent(db, { correlation_id: "batch-2", rfp_id: null, event_type: "proposed_change.proposed", actor_id: "nikki.parker", metadata: { source: "notes" } });
    const alone = recordEvent(db, { correlation_id: "batch-3", rfp_id: null, event_type: "proposed_change.proposed", actor_id: "nikki.parker", metadata: { source: "notes" } });
    const marked = recordEvent(db, { correlation_id: "m", rfp_id: null, event_type: "content.restricted_set", actor_id: "scripts.markRestricted" });
    const ocr = recordEvent(db, { correlation_id: "o", rfp_id: null, event_type: "requirements.reread", actor_id: "chain.ocr" });
    const events = [chat, own, after, alone, marked, ocr];
    const persons = actorKinds(db);
    const pressed = pressedProposals(db, events, persons);
    expect(whoActed(chat, persons, pressed, roster)).toEqual({ kind: "person", person: "Nikki Parker", line: "Signet proposed a change", sub: "started by Nikki Parker" });
    expect(whoActed(after, persons, pressed, roster)).toMatchObject({ person: "Nikki Parker", sub: "started by Nikki Parker" });
    expect(whoActed(alone, persons, pressed, roster)).toEqual({ kind: "system", person: null, line: "Signet proposed a change", sub: null });
    expect(whoActed(marked, persons, pressed, roster)).toEqual({ kind: "system", person: null, line: "Signet marked this restricted", sub: null });
    expect(whoActed(ocr, persons, pressed, roster)).toEqual({ kind: "system", person: null, line: null, sub: null });
    const label = whoActedOn(db, events, roster);
    expect(events.map((e) => actorLabel(label(e)))).toEqual(["Nikki Parker", "Nikki Parker", "Nikki Parker", "Signet", "Signet", "Signet"]);
    expect(actorLabel(label(recordEvent(db, { correlation_id: "a", rfp_id: null, event_type: "rfp.details_edited", actor_id: "agent.bid-assistant" })))).toBe("An agent");
  });
});
