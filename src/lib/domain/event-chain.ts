import { createHash } from "node:crypto";
import { asc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "./db";
import { declared_change, workflow_events } from "./schema";
import type { Tx } from "./tx";

/**
 * The record is tamper-evident. Each workflow event carries `hash`, a sha256 over the hash
 * of the event before it (`prev_hash`) and every field of its own, so changing, inserting or
 * removing a row anywhere breaks every link after it. recordEvent (./events.ts) is the only
 * writer; triggers (drizzle/0040) refuse UPDATE and DELETE outright, except on the paths that make
 * a declared change, which hold the app.declared_change flag (a row in `declared_change`) inside
 * their own transaction.
 *
 * A declared change is accounted for on the record, so the chain still verifies across it:
 * - A D-145 RFP delete removes that RFP's events by design. Before it does, its `rfp.deleted`
 *   event lists each removed event's sequence and hash (`removed_events`): what was taken out is
 *   accounted for, though its text is gone.
 * - A person's erasure rewrites their name, contact details and actor id in the events
 *   that hold them. Its `person.erased` event lists each rewritten row's sequence and stored hash
 *   (`touched`); the stored hashes are left as they were, so the links after it still hold, and
 *   a row whose fields no longer match its hash is accepted only when a later erasure lists it.
 * - The demo reset, which only runs on demo copies, lists what it removes in the settings row
 *   `event_chain_removed`.
 *
 * A future migration that updates or deletes workflow_events rows must insert a declared_change
 * row first, delete it after, and list what it changed the same way, or the triggers refuse it and
 * the chain check reports it.
 *
 * The chain proves the record wasn't edited by someone who couldn't also recompute every hash
 * after the edit. The weekly check logs the newest hash, which puts it outside the database (in
 * the platform's logs and the error tracker) where rewriting the whole file can't reach it.
 */

export const GENESIS = "0".repeat(64);

type EventRow = typeof workflow_events.$inferSelect;
/** The fields a hash covers: everything but the hashes themselves. */
export type Hashable = Omit<EventRow, "prev_hash" | "hash">;

/** JSON with keys in a fixed order, so a value hashes the same however it was stored and read back. */
export function canonical(value: unknown): string {
  // A Date (or anything with toJSON) hashes as what JSON storage keeps of it.
  if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") return canonical((value as { toJSON: () => unknown }).toJSON());
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

export function eventHash(prev: string, e: Hashable): string {
  const fields = [
    e.sequence,
    e.event_id,
    e.correlation_id,
    e.rfp_id ?? null,
    e.intake_event_id ?? null,
    e.event_type,
    e.previous_state ?? null,
    e.new_state ?? null,
    e.actor_type,
    e.actor_id,
    e.event_at,
    e.reason ?? null,
    e.related_object_type ?? null,
    e.related_object_id ?? null,
    e.metadata ?? {},
  ];
  return createHash("sha256").update(`${prev}\n${canonical(fields)}`).digest("hex");
}

/** Where the next event goes: its sequence and the hash it links to. One synchronous read, so nothing interleaves. */
export function chainHead(db: Db | Tx): { next: number; prev: string } {
  const seq = db.get<{ seq: number } | undefined>(sql`select seq from sqlite_sequence where name = 'workflow_events'`)?.seq ?? 0;
  const last = db.select({ sequence: workflow_events.sequence, hash: workflow_events.hash }).from(workflow_events).orderBy(sql`${workflow_events.sequence} desc`).limit(1).get();
  return { next: Math.max(seq, last?.sequence ?? 0) + 1, prev: last?.hash ?? GENESIS };
}

/** Hashes for the rows written before the chain existed, oldest first. Writes only the two new columns. */
export function fillChain(db: Db): number {
  const client = db.$client;
  const pending = client.prepare(`select count(*) as n from workflow_events where hash is null`).get() as { n: number };
  if (!pending.n) return 0;
  let filled = 0;
  client.transaction(() => {
    let prev = GENESIS;
    let after = 0;
    const page = client.prepare(`select * from workflow_events where sequence > ? order by sequence limit 2000`);
    const set = client.prepare(`update workflow_events set prev_hash = ?, hash = ? where sequence = ? and hash is null`);
    for (;;) {
      const rows = (page.all(after) as Array<Record<string, unknown>>).map(fromRaw);
      if (!rows.length) break;
      for (const r of rows) {
        if (r.hash) prev = r.hash;
        else {
          const hash = eventHash(prev, r);
          set.run(prev, hash, r.sequence);
          prev = hash;
          filled++;
        }
        after = r.sequence;
      }
    }
  })();
  return filled;
}

function fromRaw(r: Record<string, unknown>): EventRow {
  return { ...(r as unknown as EventRow), metadata: typeof r.metadata === "string" ? (JSON.parse(r.metadata) as Record<string, unknown>) : ((r.metadata as Record<string, unknown>) ?? {}) };
}

export interface ChainCheck {
  ok: boolean;
  checked: number;
  /** The newest event's sequence and hash: the value worth keeping somewhere else. */
  head: { sequence: number; hash: string } | null;
  /** The first place the chain doesn't hold, in words, with the sequence it was found at. */
  broken: { sequence: number; problem: string } | null;
}

/**
 * Walks the whole chain. A row whose hash doesn't match its fields was edited, unless a later
 * erasure lists that row with that stored hash; a row whose prev_hash isn't the hash before it
 * means something was inserted or removed, unless an rfp.deleted event accounts for exactly what
 * is missing there.
 */
export function verifyChain(db: Db): ChainCheck {
  const client = db.$client;
  // No declared change outlives its own synchronous write, so a flag still set here was left behind
  // (a process killed mid-change), and while it stands the triggers refuse nothing.
  const flag = client.prepare(`select reason from declared_change limit 1`).get() as { reason: string } | undefined;
  if (flag) return { ok: false, checked: 0, head: null, broken: { sequence: 0, problem: `The declared-change flag (${flag.reason}) was left set, so the record is not guarded against edits.` } };
  // What D-145 deletes took out, by sequence: their hashes stand in for the rows.
  const removed = new Map<number, string>();
  const lists = (client.prepare(`select metadata from workflow_events where event_type = 'rfp.deleted'`).all() as Array<{ metadata: string }>).map(
    (r) => (JSON.parse(r.metadata) as { removed_events?: string[] }).removed_events ?? [],
  );
  const demo = client.prepare(`select value from settings where key = ?`).get(DEMO_REMOVED_KEY) as { value: string } | undefined;
  if (demo) lists.push(JSON.parse(demo.value) as string[]);
  for (const item of lists.flat()) {
    const [seq, hash] = item.split(":");
    if (hash) removed.set(Number(seq), hash);
  }
  // What erasures rewrote in place: the row's sequence, the hash it keeps, and the erasure's own sequence.
  const rewritten = new Map<string, number>();
  for (const r of client.prepare(`select sequence, metadata from workflow_events where event_type = 'person.erased'`).all() as Array<{ sequence: number; metadata: string }>) {
    for (const t of (JSON.parse(r.metadata) as { touched?: Array<{ sequence: number; hash?: string }> }).touched ?? []) if (t.hash) rewritten.set(`${t.sequence}:${t.hash}`, r.sequence);
  }
  let prev = GENESIS;
  let prevSeq = 0;
  let checked = 0;
  let after = 0;
  const page = client.prepare(`select * from workflow_events where sequence > ? order by sequence limit 2000`);
  const fail = (sequence: number, problem: string): ChainCheck => ({ ok: false, checked, head: null, broken: { sequence, problem } });
  for (;;) {
    const rows = (page.all(after) as Array<Record<string, unknown>>).map(fromRaw);
    if (!rows.length) break;
    for (const r of rows) {
      // Bridge a gap with what an RFP delete or the demo reset listed; anything else missing is a
      // break. When every missing row was listed, the next row may also link to the row before the
      // gap: a removal at the tail leaves nothing after it, so the next event chains to what survived.
      const beforeGap = prev;
      let listed = r.sequence > prevSeq + 1;
      for (let s = prevSeq + 1; s < r.sequence; s++) {
        const h = removed.get(s);
        if (h) prev = h;
        else listed = false;
      }
      if (!r.hash) return fail(r.sequence, "This event has no hash.");
      if (listed && r.prev_hash === beforeGap) prev = beforeGap;
      if (r.prev_hash !== prev) return fail(r.sequence, "This event does not follow the one before it: an event was inserted or removed here.");
      if (eventHash(prev, r) !== r.hash && !((rewritten.get(`${r.sequence}:${r.hash}`) ?? 0) > r.sequence))
        return fail(r.sequence, "This event's fields do not match its hash: it was changed after it was written.");
      prev = r.hash;
      prevSeq = r.sequence;
      checked++;
      after = r.sequence;
    }
  }
  return { ok: true, checked, head: checked ? { sequence: prevSeq, hash: prev } : null, broken: null };
}

/**
 * Runs `fn` holding the app.declared_change flag, so it may update or delete events: for the D-145
 * RFP delete, a person's erasure and the demo reset, each of which lists what it changed, and the
 * Ask eval's plant on its throwaway fixture copy (src/lib/ask/eval/run.ts). The
 * delete and the erasure call it inside their transaction, so no other writer ever sees the flag;
 * the demo reset can't (it turns foreign keys off, which SQLite ignores inside a transaction) and
 * runs only on a demo copy. Either way the flag is gone when `fn` returns or throws.
 */
export function declaredChange<T>(tx: Db | Tx, reason: "rfp_delete" | "person_erase" | "demo_reset" | "eval_plant", fn: () => T): T {
  // Not reentrant: the reason is the key, so a nested change with the same reason would fail the
  // insert here rather than drop the outer one's flag early.
  tx.insert(declared_change).values({ reason }).run();
  try {
    return fn();
  } finally {
    tx.delete(declared_change).where(eq(declared_change.reason, reason)).run();
  }
}

/**
 * At open: drops a declared-change flag a killed process left behind. No declared change spans a
 * process (the live paths hold it only inside one synchronous transaction), so any row here is a
 * leftover; clearing it re-arms the triggers. Returns what was cleared, for the log.
 */
export function clearLeftoverFlag(db: Db): string[] {
  const rows = db.$client.prepare(`delete from declared_change returning reason`).all() as Array<{ reason: string }>;
  return rows.map((r) => r.reason);
}

/** Each listed row's stored hash, for the person.erased event that accounts for rewriting them. */
export function storedHashes(db: Db | Tx, sequences: number[]): Array<{ sequence: number; hash: string | null }> {
  if (!sequences.length) return [];
  return db
    .select({ sequence: workflow_events.sequence, hash: workflow_events.hash })
    .from(workflow_events)
    .where(inArray(workflow_events.sequence, sequences))
    .orderBy(asc(workflow_events.sequence))
    .all();
}

/** The settings row where the demo reset lists the events it removed. */
export const DEMO_REMOVED_KEY = "event_chain_removed";

/** The removed events' sequence:hash pairs, for the rfp.deleted event that accounts for them. */
export function removedEvents(db: Db | Tx, rfp_id: string): string[] {
  return db
    .select({ sequence: workflow_events.sequence, hash: workflow_events.hash })
    .from(workflow_events)
    .where(eq(workflow_events.rfp_id, rfp_id))
    .orderBy(asc(workflow_events.sequence))
    .all()
    .map((r) => `${r.sequence}:${r.hash ?? ""}`);
}


/** The demo reset lists what it is about to remove, so the chain still verifies on a demo copy. */
export function noteDemoRemoval(db: Db, where: ReturnType<typeof sql>): number {
  const rows = db.all<{ sequence: number; hash: string | null }>(sql`select sequence, hash from workflow_events where ${where} order by sequence`);
  const listed = db.$client.prepare(`select value from settings where key = ?`).get(DEMO_REMOVED_KEY) as { value: string } | undefined;
  const all = [...(listed ? (JSON.parse(listed.value) as string[]) : []), ...rows.filter((r) => r.hash).map((r) => `${r.sequence}:${r.hash}`)];
  const at = new Date().toISOString();
  db.$client
    .prepare(`insert into settings (key, value, updated_at) values (?, ?, ?) on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`)
    .run(DEMO_REMOVED_KEY, JSON.stringify(all), at);
  return rows.length;
}

/** The weekly check (with the library sweep): logs the head, and a break becomes a Today act. */
export function checkChain(
  db: Db,
  record: { worked: () => void; failed: (problem: string) => void },
  log: { verified: (fields: Record<string, unknown>) => void; broken: (fields: Record<string, unknown>) => void },
): ChainCheck {
  const r = verifyChain(db);
  if (r.ok) {
    log.verified({ checked: r.checked, head_sequence: r.head?.sequence ?? null, head_hash: r.head?.hash ?? null });
    record.worked();
  } else {
    log.broken({ checked: r.checked, at_sequence: r.broken?.sequence, problem: r.broken?.problem });
    record.failed(`Event ${r.broken?.sequence}: ${r.broken?.problem}`);
  }
  return r;
}
