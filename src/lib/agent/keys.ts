import { createHash, randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { AGENT_LANE } from "@/lib/domain/enums";
import { agent_keys, workflow_events } from "@/lib/domain/schema";
import type { AgentIdentity, OpKind } from "./ops";

/**
 * D-079. Keys for agents reaching /api/mcp. A key is 32 random bytes, stored only as its sha256,
 * shown once when made. Each acts for one person, within its lanes and daily cap, until it
 * expires or is revoked. The site password does not work on /api/mcp, and a key opens no page.
 */

export type AgentKeyRow = typeof agent_keys.$inferSelect;

export const KEY_PREFIX = "rfx_";
export const MAX_KEY_DAYS = 30;
export const MAX_KEY_CAP_USD = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

function event(db: Db, row: AgentKeyRow, event_type: "agent_key.created" | "agent_key.revoked", actor_id: string, metadata: Record<string, unknown>) {
  db.insert(workflow_events)
    .values({ correlation_id: `agent-key-${row.key_id}`, event_type, actor_type: "user", actor_id, related_object_type: "agent_key", related_object_id: row.key_id, metadata })
    .run();
}

export interface NewKeyInput {
  name: string;
  on_behalf_of: string;
  lanes: OpKind[];
  daily_cap_usd: number;
  days: number;
  created_by: string;
}

export type NewKeyResult = { ok: true; key: string; row: AgentKeyRow } | { ok: false; error: string };

export function createAgentKey(db: Db, input: NewKeyInput, now = new Date()): NewKeyResult {
  const name = input.name.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!name) return { ok: false, error: "Give the key a name, such as connor-claude." };
  if (db.select().from(agent_keys).where(eq(agent_keys.name, name)).get()) return { ok: false, error: `A key named ${name} exists. Pick another name or revoke that one.` };
  const lanes = [...new Set(input.lanes)].filter((l) => (AGENT_LANE as readonly string[]).includes(l));
  if (!lanes.includes("read")) lanes.unshift("read");
  if (!(input.daily_cap_usd >= 0 && input.daily_cap_usd <= MAX_KEY_CAP_USD)) return { ok: false, error: `The daily cap runs from $0 to $${MAX_KEY_CAP_USD}.` };
  if (!(Number.isInteger(input.days) && input.days >= 1 && input.days <= MAX_KEY_DAYS)) return { ok: false, error: `A key lasts 1 to ${MAX_KEY_DAYS} days.` };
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

export function revokeAgentKey(db: Db, key_id: string, actor_id: string, now = new Date()): boolean {
  const row = db.select().from(agent_keys).where(eq(agent_keys.key_id, key_id)).get();
  if (!row || row.revoked_at) return false;
  const revoked = db.update(agent_keys).set({ revoked_at: now.toISOString(), revoked_by: actor_id }).where(eq(agent_keys.key_id, key_id)).returning().get();
  event(db, revoked, "agent_key.revoked", actor_id, { name: row.name });
  return true;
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
  if (!row || keyState(row, now) !== "active") return null;
  db.update(agent_keys).set({ last_used_at: now.toISOString() }).where(eq(agent_keys.key_id, row.key_id)).run();
  return {
    name: row.name,
    actor_id: `agent.${row.name}`,
    on_behalf_of: row.on_behalf_of,
    lanes: new Set(row.lanes),
    daily_cap_usd: row.daily_cap_usd,
  };
}

/** The off switch: agents reach the hosted site only while AGENT_ACCESS is "on". */
export const agentAccessOn = (env: Record<string, string | undefined> = process.env) => env.AGENT_ACCESS === "on";
