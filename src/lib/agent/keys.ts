import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { AGENT_LANE } from "@/lib/domain/enums";
import { accounts, agent_keys, agent_requests, people, workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import { MAX_KEY_CAP_USD, MAX_KEY_DAYS } from "./key-limits";
import type { AgentIdentity, OpKind } from "./ops";
import { recordEvent } from "@/lib/domain/events";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-079. Keys for agents reaching /api/mcp. A key is 32 random bytes, stored only as its sha256,
 * shown once when made. Each acts for one person, within its lanes and daily cap, until it
 * expires or is revoked. The site password does not work on /api/mcp, and a key opens no page.
 *
 * G-04. A key is a credential, so a super admin grants every lane above read; anyone who may
 * change things can make a read-only key for themselves. Each person revokes their own keys, a
 * super admin anyone's. A key never outlives its person: turning them off or making them a viewer
 * revokes their keys, and a key whose person can't sign in any more is refused at the door.
 */

export type AgentKeyRow = typeof agent_keys.$inferSelect;

export const KEY_PREFIX = "rfx_";
export { MAX_KEY_CAP_USD, MAX_KEY_DAYS };

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

function event(db: Db | Tx, row: AgentKeyRow, event_type: "agent_key.created" | "agent_key.revoked" | "agent_key.changed", actor_id: string, metadata: Record<string, unknown>) {
  recordEvent(db, { correlation_id: `agent-key-${row.key_id}`, event_type, actor_type: "user", actor_id, related_object_type: "agent_key", related_object_id: row.key_id, metadata });
}

/** A key's name as it is kept: lower case, words joined by hyphens. */
export const keyName = (raw: string) => raw.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const NAME_NEEDED = "Give the key a name, such as connor-claude.";

/** Read is always on; unknown lanes are dropped. */
function cleanLanes(raw: readonly string[]): OpKind[] {
  const lanes = [...new Set(raw)].filter((l): l is OpKind => (AGENT_LANE as readonly string[]).includes(l));
  if (!lanes.includes("read")) lanes.unshift("read");
  return lanes;
}
const capProblem = (usd: number) => (usd >= 0 && usd <= MAX_KEY_CAP_USD ? null : `The daily cap runs from $0 to $${MAX_KEY_CAP_USD}.`);
const daysProblem = (days: number) => (Number.isInteger(days) && days >= 1 && days <= MAX_KEY_DAYS ? null : `A key lasts 1 to ${MAX_KEY_DAYS} days.`);

/** The names a key has had before, from its change events. */
const formerName = (metadata: unknown): string | null => {
  const from = (metadata as { changes?: { name?: { from?: unknown } } } | null)?.changes?.name?.from;
  return typeof from === "string" ? from : null;
};

/**
 * Why a name can't be used, or null. A name any key has gone by stays that key's, so an agent's
 * record, its spend and its requests never read as another key's (D-113).
 */
function nameTaken(db: Db, name: string, key_id: string | null): string | null {
  const holder = db.select().from(agent_keys).where(eq(agent_keys.name, name)).get();
  if (holder && holder.key_id !== key_id) return `A key named ${name} exists. Pick another name${holder.revoked_at ? "" : " or revoke that one"}.`;
  const changes = db.select({ id: workflow_events.related_object_id, metadata: workflow_events.metadata }).from(workflow_events).where(eq(workflow_events.event_type, "agent_key.changed")).all();
  const earlier = changes.find((e) => e.id !== key_id && formerName(e.metadata) === name);
  return earlier ? `Another key used to be called ${name}. Pick another name.` : null;
}

export interface NewKeyInput {
  name: string;
  on_behalf_of: string;
  lanes: OpKind[];
  daily_cap_usd: number;
  days: number;
  created_by: string;
}

export const LANES_NEED_SUPER_ADMIN = "Only a super admin can give a key more than read. Make a read-only key, or ask a super admin.";

/** G-04. Why these lanes can't be granted by this person, or null: lanes above read are a super admin's to grant. */
export const lanesProblem = (lanes: readonly string[], by_super_admin: boolean): string | null =>
  by_super_admin || cleanLanes(lanes).every((l) => l === "read") ? null : LANES_NEED_SUPER_ADMIN;

export type NewKeyResult = { ok: true; key: string; row: AgentKeyRow } | { ok: false; error: string };

export function createAgentKey(db: Db, input: NewKeyInput, now = new Date()): NewKeyResult {
  const name = keyName(input.name);
  if (!name) return { ok: false, error: NAME_NEEDED };
  const taken = nameTaken(db, name, null);
  if (taken) return { ok: false, error: taken };
  const lanes = cleanLanes(input.lanes);
  const problem = capProblem(input.daily_cap_usd) ?? daysProblem(input.days);
  if (problem) return { ok: false, error: problem };
  if (!input.on_behalf_of.trim()) return { ok: false, error: "Name the person the agent works for." };

  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const row = db
    .insert(agent_keys)
    .values({
      name,
      key_hash: hashKey(key),
      key_hint: key.slice(0, KEY_PREFIX.length + 4),
      on_behalf_of: input.on_behalf_of.trim(),
      lanes,
      daily_cap_usd: input.daily_cap_usd,
      expires_at: new Date(now.getTime() + input.days * DAY_MS).toISOString(),
      created_by: input.created_by,
    })
    .returning()
    .get();
  event(db, row, "agent_key.created", input.created_by, { name, lanes, daily_cap_usd: row.daily_cap_usd, expires_at: row.expires_at, on_behalf_of: row.on_behalf_of });
  return { ok: true, key, row };
}

export function revokeAgentKey(db: Db | Tx, key_id: string, actor_id: string, now = new Date(), reason?: string): boolean {
  const row = db.select().from(agent_keys).where(eq(agent_keys.key_id, key_id)).get();
  if (!row || row.revoked_at) return false;
  const revoked = db.update(agent_keys).set({ revoked_at: now.toISOString(), revoked_by: actor_id }).where(eq(agent_keys.key_id, key_id)).returning().get();
  event(db, revoked, "agent_key.revoked", actor_id, { name: row.name, ...(reason ? { reason } : {}) });
  return true;
}

/** G-04. Whose key a person may revoke: their own (made by them or acting for them), or anyone's for a super admin. */
export const mayRevoke = (row: Pick<AgentKeyRow, "on_behalf_of" | "created_by">, who: { actor_id: string; super_admin: boolean }) =>
  who.super_admin || row.on_behalf_of === who.actor_id || row.created_by === who.actor_id;

/**
 * G-04. Revokes every live key acting for a person, when they are turned off or made a viewer.
 * Each revoke is its own `agent_key.revoked` event with the reason. Returns how many it revoked.
 */
export function revokeKeysFor(db: Db | Tx, on_behalf_of: string, actor_id: string, reason: string, now = new Date()): number {
  const live = db.select().from(agent_keys).where(and(eq(agent_keys.on_behalf_of, on_behalf_of), isNull(agent_keys.revoked_at))).all();
  return live.filter((k) => revokeAgentKey(db, k.key_id, actor_id, now, reason)).length;
}

/**
 * G-04. Whether the person a key acts for may still have one: when they have an account, it is
 * on and its role may change things. A key made before sign-in, for someone with no account, stands.
 */
function personStillActs(db: Db, on_behalf_of: string): boolean {
  const a = db.select({ role: accounts.role, off: accounts.turned_off_at }).from(accounts).where(eq(accounts.actor_id, on_behalf_of)).get();
  return !a || (!a.off && a.role !== "viewer");
}

export interface KeyChangeInput {
  key_id: string;
  /** Each field changes only when given. */
  name?: string;
  lanes?: string[];
  daily_cap_usd?: number;
  /** A new lifetime counted from now: 1 to MAX_KEY_DAYS days, the same limits as a new key. */
  days?: number;
  actor_id: string;
}

type Change<T> = { from: T; to: T };
export interface KeyChanges {
  name?: Change<string>;
  lanes?: Change<string[]>;
  daily_cap_usd?: Change<number>;
  expires_at?: Change<string>;
}

export type KeyChangeResult = { ok: true; row: AgentKeyRow; changes: KeyChanges } | { ok: false; error: string };

/**
 * D-113 (audit AE-4). A super admin changes a live key's name, lanes, daily cap or expiry in
 * place. The secret is untouched and never shown again. One `agent_key.changed` event carries
 * both sides of every field that moved. A new name takes the key's open requests with it, and
 * the day's spend under the old name still counts against the cap (spend.ts keyNames).
 */
export function updateAgentKey(db: Db, input: KeyChangeInput, now = new Date()): KeyChangeResult {
  const row = db.select().from(agent_keys).where(eq(agent_keys.key_id, input.key_id)).get();
  if (!row) return { ok: false, error: "That key isn't on file. Reload to see the keys." };
  const state = keyState(row, now);
  if (state !== "active") return { ok: false, error: state === "revoked" ? "That key is revoked. Make a new one instead." : "That key has expired. Make a new one instead." };

  const changes: KeyChanges = {};
  if (input.name !== undefined) {
    const name = keyName(input.name);
    if (!name) return { ok: false, error: NAME_NEEDED };
    if (name !== row.name) {
      const taken = nameTaken(db, name, row.key_id);
      if (taken) return { ok: false, error: taken };
      changes.name = { from: row.name, to: name };
    }
  }
  if (input.lanes !== undefined) {
    const lanes = cleanLanes(input.lanes);
    const sorted = (l: readonly string[]) => [...l].sort().join(",");
    if (sorted(lanes) !== sorted(row.lanes)) changes.lanes = { from: row.lanes, to: lanes };
  }
  if (input.daily_cap_usd !== undefined) {
    const problem = capProblem(input.daily_cap_usd);
    if (problem) return { ok: false, error: problem };
    if (input.daily_cap_usd !== row.daily_cap_usd) changes.daily_cap_usd = { from: row.daily_cap_usd, to: input.daily_cap_usd };
  }
  if (input.days !== undefined) {
    const problem = daysProblem(input.days);
    if (problem) return { ok: false, error: problem };
    changes.expires_at = { from: row.expires_at, to: new Date(now.getTime() + input.days * DAY_MS).toISOString() };
  }
  if (!Object.keys(changes).length) return { ok: true, row, changes };

  const updated = db
    .update(agent_keys)
    .set({
      ...(changes.name && { name: changes.name.to }),
      ...(changes.lanes && { lanes: changes.lanes.to as AgentKeyRow["lanes"] }),
      ...(changes.daily_cap_usd && { daily_cap_usd: changes.daily_cap_usd.to }),
      ...(changes.expires_at && { expires_at: changes.expires_at.to }),
    })
    .where(eq(agent_keys.key_id, row.key_id))
    .returning()
    .get();
  if (changes.name) {
    // The agent's requests follow it, so list_my_requests and its routines still find them. Activity keeps the name each was filed under.
    db.update(agent_requests).set({ agent_name: changes.name.to }).where(eq(agent_requests.agent_name, changes.name.from)).run();
  }
  event(db, updated, "agent_key.changed", input.actor_id, { name: updated.name, changes });
  return { ok: true, row: updated, changes };
}

/**
 * #395 L2, L3. What a super admin should know about a live key that its row doesn't say:
 * - `granted_by`: lanes above read that its person couldn't grant today (they aren't a super admin
 *   now). A key keeps the lanes it was given, so the row names who gave them: whoever last changed
 *   its lanes, else whoever made it.
 * - `no_account`: its person has no sign-in account. Account changes revoke a person's keys, so
 *   this one stands until it expires or someone revokes it (keys made before sign-in).
 */
export function keyNotes(db: Db, keys: readonly AgentKeyRow[], now = new Date()): Map<string, { granted_by?: string; no_account?: true }> {
  const out = new Map<string, { granted_by?: string; no_account?: true }>();
  const live = keys.filter((k) => keyState(k, now) === "active");
  if (!live.length) return out;
  const holders = new Map(
    db
      .select({ actor_id: accounts.actor_id, role: accounts.role, name: people.name })
      .from(accounts)
      .innerJoin(people, eq(people.person_id, accounts.person_id))
      .all()
      .map((a) => [a.actor_id, a] as const),
  );
  const nameOf = (actor_id: string) => holders.get(actor_id)?.name ?? actorName(actor_id);
  // Who last changed each key's lanes, oldest first so the latest wins.
  const lanesBy = new Map<string, string>();
  for (const e of db
    .select({ id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(eq(workflow_events.event_type, "agent_key.changed"))
    .orderBy(workflow_events.sequence)
    .all()) {
    if (e.id && (e.metadata as { changes?: { lanes?: unknown } } | null)?.changes?.lanes) lanesBy.set(e.id, e.actor_id);
  }
  for (const k of live) {
    const holder = holders.get(k.on_behalf_of);
    const note: { granted_by?: string; no_account?: true } = {};
    if (!holder) note.no_account = true;
    else if (holder.role !== "super_admin" && k.lanes.some((l) => l !== "read")) note.granted_by = nameOf(lanesBy.get(k.key_id) ?? k.created_by);
    if (note.granted_by || note.no_account) out.set(k.key_id, note);
  }
  return out;
}

export function listAgentKeys(db: Db): AgentKeyRow[] {
  return db.select().from(agent_keys).orderBy(desc(agent_keys.created_at)).all();
}

export const keyState = (row: AgentKeyRow, now = new Date()): "active" | "expired" | "revoked" =>
  row.revoked_at ? "revoked" : row.expires_at <= now.toISOString() ? "expired" : "active";

/** The identity a bearer key carries, or null when it is unknown, expired or revoked. */
export function agentForKey(db: Db, authorization: string | null, now = new Date()): AgentIdentity | null {
  const key = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : null;
  if (!key?.startsWith(KEY_PREFIX)) return null;
  const row = db.select().from(agent_keys).where(eq(agent_keys.key_hash, hashKey(key))).get();
  if (!row || keyState(row, now) !== "active" || !personStillActs(db, row.on_behalf_of)) return null;
  db.update(agent_keys).set({ last_used_at: now.toISOString() }).where(eq(agent_keys.key_id, row.key_id)).run();
  return {
    name: row.name,
    key_id: row.key_id,
    actor_id: `agent.${row.name}`,
    on_behalf_of: row.on_behalf_of,
    lanes: new Set(row.lanes),
    daily_cap_usd: row.daily_cap_usd,
  };
}

/** The off switch: agents reach the hosted site only while AGENT_ACCESS is "on". */
export const agentAccessOn = (env: Record<string, string | undefined> = process.env) => env.AGENT_ACCESS === "on";
