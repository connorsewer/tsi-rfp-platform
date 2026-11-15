import { seedPeople } from "@/test/people";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { openDb } from "./db";
import { checkChain, clearLeftoverFlag, declaredChange, canonical, eventHash, fillChain, GENESIS, noteDemoRemoval, verifyChain } from "./event-chain";
import { recordEvent, recordEvents } from "./events";
import * as S from "./schema";
import { deleteRfp } from "@/lib/rfp/delete";

const ev = (n: number, extra: Partial<Parameters<typeof recordEvent>[1]> = {}) => ({ correlation_id: `c${n}`, event_type: "rfp.created" as const, actor_type: "user" as const, actor_id: "nikki.parker", ...extra });

describe("the event chain", () => {
  it("links every event to the one before it, one at a time or in a batch", () => {
    const db = openDb(":memory:");
    const a = recordEvent(db, ev(1, { metadata: { b: 2, a: [1, { y: null, x: "z" }] } }));
    const [b, c] = recordEvents(db, [ev(2), ev(3, { via: "ask" })]);
    expect(a.prev_hash).toBe(GENESIS);
    expect(b.prev_hash).toBe(a.hash);
    expect(c.prev_hash).toBe(b.hash);
    expect([a.sequence, b.sequence, c.sequence]).toEqual([1, 2, 3]);
    expect(verifyChain(db)).toEqual({ ok: true, checked: 3, head: { sequence: 3, hash: c.hash }, broken: null });
  });

  it("hashes a value the same however its keys were ordered, and a Date as JSON keeps it", () => {
    expect(canonical({ b: 1, a: { d: 2, c: 3 } })).toBe(canonical({ a: { c: 3, d: 2 }, b: 1 }));
    expect(canonical({ at: new Date("2026-10-09T00:00:00Z"), gone: undefined })).toBe('{"at":"2026-10-09T00:00:00.000Z"}');
  });

  it("refuses an update or a delete outright", () => {
    const db = openDb(":memory:");
    const a = recordEvent(db, ev(1));
    expect(() => db.update(S.workflow_events).set({ reason: "rewritten" }).where(eq(S.workflow_events.sequence, a.sequence)).run()).toThrow(/append-only/);
    expect(() => db.delete(S.workflow_events).run()).toThrow(/append-only/);
    expect(db.select().from(S.workflow_events).all()).toHaveLength(1);
  });

  it("the weekly check calls worked and verified on a whole chain, failed and broken on a changed one", () => {
    const calls: string[] = [];
    const record = { worked: () => calls.push("worked"), failed: (problem: string) => calls.push(`failed ${problem}`) };
    const log = { verified: () => calls.push("verified"), broken: () => calls.push("broken") };
    const whole = openDb(":memory:");
    recordEvents(whole, [ev(1), ev(2)]);
    checkChain(whole, record, log);
    expect(calls).toEqual(["verified", "worked"]);

    calls.length = 0;
    const edited = openDb(":memory:");
    recordEvents(edited, [ev(1), ev(2)]);
    edited.run(sql`drop trigger workflow_events_no_update`);
    edited.run(sql`update workflow_events set actor_id = 'someone.else' where sequence = 2`);
    checkChain(edited, record, log);
    expect(calls).toEqual(["broken", expect.stringMatching(/^failed Event 2: .*changed after it was written/)]);
  });

  it("finds a row changed, removed or slipped in behind the app's back", () => {
    const edited = openDb(":memory:");
    recordEvents(edited, [ev(1), ev(2), ev(3)]);
    edited.run(sql`drop trigger workflow_events_no_update`);
    edited.run(sql`update workflow_events set actor_id = 'someone.else' where sequence = 2`);
    expect(verifyChain(edited).broken).toEqual({ sequence: 2, problem: expect.stringMatching(/changed after it was written/) });

    const removed = openDb(":memory:");
    recordEvents(removed, [ev(1), ev(2), ev(3)]);
    removed.run(sql`drop trigger workflow_events_no_delete`);
    removed.run(sql`delete from workflow_events where sequence = 2`);
    expect(verifyChain(removed).broken).toEqual({ sequence: 3, problem: expect.stringMatching(/inserted or removed/) });

    const forged = openDb(":memory:");
    recordEvents(forged, [ev(1), ev(2)]);
    forged.insert(S.workflow_events).values({ ...ev(9), hash: "f".repeat(64), prev_hash: "e".repeat(64) }).run();
    expect(verifyChain(forged).ok).toBe(false);
  });

  it("gives rows from before the chain their hashes once, writing nothing else", () => {
    const db = openDb(":memory:");
    db.insert(S.workflow_events).values([ev(1), ev(2, { metadata: { k: 1 } })]).run();
    const before = db.select().from(S.workflow_events).all();
    expect(fillChain(db)).toBe(2);
    expect(fillChain(db)).toBe(0);
    const after = db.select().from(S.workflow_events).all();
    expect(after.map(({ hash, prev_hash, ...r }) => (void hash, void prev_hash, r))).toEqual(before.map(({ hash, prev_hash, ...r }) => (void hash, void prev_hash, r)));
    const next = recordEvent(db, ev(3));
    expect(next.prev_hash).toBe(after[1].hash);
    expect(verifyChain(db).ok).toBe(true);
    // A filled row is as fixed as any other.
    expect(() => db.$client.prepare("update workflow_events set hash = null where sequence = 1").run()).toThrow(/append-only/);
  });

  it("still verifies after an RFP is deleted (D-145), because its own event lists what went", () => {
    const db = openDb(":memory:");
    const keep = db.insert(S.rfp_opportunities).values({ rfp_name: "Keep", issuer_name: "I" }).returning().get();
    const gone = db.insert(S.rfp_opportunities).values({ rfp_name: "Gone", issuer_name: "I" }).returning().get();
    recordEvent(db, ev(1, { rfp_id: keep.rfp_id }));
    recordEvent(db, ev(2, { rfp_id: gone.rfp_id }));
    recordEvent(db, ev(3, { rfp_id: keep.rfp_id }));
    recordEvent(db, ev(4, { rfp_id: gone.rfp_id }));
    expect(deleteRfp(db, { rfp_id: gone.rfp_id, confirm: "delete", actor_id: "nikki.parker" }, null).ok).toBe(true);
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.rfp_id, gone.rfp_id)).all()).toEqual([]);
    const deleted = db.select().from(S.workflow_events).where(eq(S.workflow_events.event_type, "rfp.deleted")).get()!;
    expect((deleted.metadata as { removed_events: string[] }).removed_events.map((r) => r.split(":")[0])).toEqual(["2", "4"]);
    recordEvent(db, ev(6));
    expect(verifyChain(db)).toMatchObject({ ok: true, checked: 4 });
    // The guard never outlives the delete.
    expect(db.select().from(S.declared_change).all()).toEqual([]);
    expect(() => db.delete(S.workflow_events).run()).toThrow(/append-only/);
  });

  it("still verifies on a demo copy after the reset lists what it removed", () => {
    const db = openDb(":memory:");
    recordEvents(db, [ev(1), ev(2, { intake_event_id: "demo" }), ev(3)]);
    noteDemoRemoval(db, sql`intake_event_id = 'demo'`);
    declaredChange(db, "demo_reset", () => db.run(sql`delete from workflow_events where intake_event_id = 'demo'`));
    expect(verifyChain(db)).toMatchObject({ ok: true, checked: 2 });
  });

  it("still verifies after the reset removes the newest events and the next one chains to what survived", () => {
    const db = openDb(":memory:");
    const [, two] = recordEvents(db, [ev(1), ev(2), ev(3, { intake_event_id: "demo" }), ev(4, { intake_event_id: "demo" })]);
    noteDemoRemoval(db, sql`intake_event_id = 'demo'`);
    declaredChange(db, "demo_reset", () => db.run(sql`delete from workflow_events where intake_event_id = 'demo'`));
    const five = recordEvent(db, ev(5));
    expect(five).toMatchObject({ sequence: 5, prev_hash: two.hash });
    expect(verifyChain(db)).toMatchObject({ ok: true, checked: 3 });
  });

  it("still finds a gap only partly listed, even when the next row links to before it", () => {
    const db = openDb(":memory:");
    const [, two] = recordEvents(db, [ev(1), ev(2), ev(3, { intake_event_id: "demo" }), ev(4)]);
    noteDemoRemoval(db, sql`intake_event_id = 'demo'`);
    db.run(sql`drop trigger workflow_events_no_delete`);
    db.run(sql`delete from workflow_events where sequence in (3, 4)`);
    recordEvent(db, ev(5));
    expect(db.select().from(S.workflow_events).where(eq(S.workflow_events.sequence, 5)).get()?.prev_hash).toBe(two.hash);
    expect(verifyChain(db).broken).toEqual({ sequence: 5, problem: expect.stringMatching(/inserted or removed/) });
  });

  it("reports a declared-change flag left set, and clears it at the next open", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "chain-")), "rfp.sqlite");
    const db = openDb(file);
    seedPeople(db, "nikki.parker");
    recordEvent(db, ev(1));
    // A process killed between setting the flag and clearing it.
    db.insert(S.declared_change).values({ reason: "demo_reset", set_at: new Date().toISOString() }).run();
    expect(verifyChain(db)).toMatchObject({ ok: false, broken: { sequence: 0, problem: expect.stringMatching(/left set/) } });
    db.$client.close();
    const reopened = openDb(file);
    expect(reopened.select().from(S.declared_change).all()).toEqual([]);
    expect(verifyChain(reopened)).toMatchObject({ ok: true, checked: 1 });
    expect(() => reopened.delete(S.workflow_events).run()).toThrow(/append-only/);
    expect(clearLeftoverFlag(reopened)).toEqual([]);
    reopened.$client.close();
  });

  it("is a pure function of the previous hash and the row's fields", () => {
    const row = { sequence: 1, event_id: "e", correlation_id: "c", rfp_id: null, intake_event_id: null, event_type: "rfp.created", previous_state: null, new_state: null, actor_type: "user", actor_id: "a", event_at: "2026-10-09T00:00:00.000Z", reason: null, related_object_type: null, related_object_id: null, metadata: {} } as const;
    expect(eventHash(GENESIS, row)).toBe(eventHash(GENESIS, { ...row }));
    expect(eventHash(GENESIS, row)).not.toBe(eventHash("1".repeat(64), row));
  });
});
