import { randomBytes } from "node:crypto";
import { removedFile } from "@/lib/domain/package-files";
import { and, asc, desc, eq, gt, inArray, max } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import type { WORKFLOW_EVENT_TYPES } from "@/lib/domain/enums";
import { agent_deliveries, agent_hooks, agent_keys, agent_requests, agent_routines, requirements, workflow_events } from "@/lib/domain/schema";
import { doneCounts } from "@/lib/review/question-done";
import { eventLabel } from "@/lib/activity/events";
import { dayInZone, teamZone, zonedWallToUtc } from "@/lib/time/zone";
import { keyState, type AgentKeyRow } from "./keys";
import { instructionsOf, playbookSpec, type Playbook, type WakeEvent } from "./playbooks";
import { practiceIds } from "@/lib/tour/practice-scope";
import { recordEvent } from "@/lib/domain/events";
import { needsSeal, openSecret, sealSecret } from "@/lib/shell/secrets";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-103. Routines wake an agent; the agent does the work. A person gives a key one wake address
 * (a signed JSON post, or a Claude routine's API trigger) and turns on playbooks. Once a minute
 * the tick (./ticker.ts) turns due schedules and new log events into deliveries in the outbox,
 * and ./deliver.ts posts them. Deliveries carry ids, event names and links, never buyer or
 * answer text: the agent reads those through its key, inside its lanes.
 */

export type HookRow = typeof agent_hooks.$inferSelect;
export type RoutineRow = typeof agent_routines.$inferSelect;
export type DeliveryRow = typeof agent_deliveries.$inferSelect;
type EventType = (typeof WORKFLOW_EVENT_TYPES)[number];

/** The log events behind each wake-up. */
const WAKE_EVENT_TYPES: Record<Exclude<WakeEvent, "schedule">, EventType[]> = {
  rfp_arrived: ["intake_event.created"],
  pursue_decided: ["bid_decision.recorded"],
  expert_replied: ["sme_question.answered"],
  answer_sent_back: ["response_item.sent_back"],
  request_decided: ["agent_request.decided"],
  expert_overdue: ["sme_question.overdue"],
  // D-122. A file counts as an addendum when its RFP's questions were read before it came (wakeFilter).
  addendum_arrived: ["package_item.captured"],
  buyer_answered: ["buyer_question.answered"],
  // Only the approval that leaves nothing unapproved wakes it (wakeFilter).
  all_approved: ["response_item.approved"],
  outcome_recorded: ["outcome.recorded"],
};

/** Events listed in one wake-up. More than this and the agent reads the rest with activity_since. */
const EVENTS_PER_WAKE = 20;
/** The Claude routine API trigger, the one address that format may post to. */
const CLAUDE_ROUTINE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;
const CLAUDE_ROUTINE_TOKEN = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/;
export const SECRET_PREFIX = "whsec_";

function event(
  db: Db,
  event_type: "agent_hook.set" | "agent_hook.removed" | "agent_routine.set" | "agent_routine.removed",
  actor_id: string,
  object_id: string,
  metadata: Record<string, unknown>,
) {
  recordEvent(db, {
    correlation_id: `agent-routine-${object_id}`,
    event_type,
    actor_type: "user",
    actor_id,
    related_object_type: event_type.startsWith("agent_hook") ? "agent_hook" : "agent_routine",
    related_object_id: object_id,
    metadata,
  });
}

function liveKey(db: Db, key_id: string, now = new Date()): AgentKeyRow | null {
  const key = db.select().from(agent_keys).where(eq(agent_keys.key_id, key_id)).get();
  return key && keyState(key, now) === "active" ? key : null;
}

/** Plain http is for a receiver on this computer only, and never in production. */
function localHttpAllowed(url: URL, env: Record<string, string | undefined>) {
  return url.protocol === "http:" && env.NODE_ENV !== "production" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
}

function checkHookUrl(raw: string, format: HookRow["format"], env: Record<string, string | undefined> = process.env): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "That isn't a web address.";
  }
  if (url.username || url.password) return "Leave the user name and password out of the address.";
  if (format === "claude_routine") return CLAUDE_ROUTINE_URL.test(url.href) ? null : "Paste the routine's API trigger URL. It ends in /fire.";
  if (url.protocol !== "https:" && !localHttpAllowed(url, env)) return "The address must start with https://.";
  return null;
}

export interface SetHookInput {
  key_id: string;
  url: string;
  format: HookRow["format"];
  /** The Claude routine's token. Kept when left blank on an edit. */
  token?: string | null;
  actor_id: string;
}

/** Saves the key's wake address. A signed_json address gets a new signing secret, returned once. */
export function setHook(
  db: Db,
  input: SetHookInput,
  env: Record<string, string | undefined> = process.env,
): { ok: true; hook: HookRow; secret: string | null } | { ok: false; error: string } {
  const key = liveKey(db, input.key_id);
  if (!key) return { ok: false, error: "That key isn't live." };
  const bad = checkHookUrl(input.url, input.format, env);
  if (bad) return { ok: false, error: bad };
  const existing = db.select().from(agent_hooks).where(eq(agent_hooks.key_id, key.key_id)).get();
  let kept: string | null = null;
  if (!input.token?.trim() && existing?.format === "claude_routine" && existing.token) {
    try {
      kept = openSecret(existing.token, sealedFor(key.key_id, "token"), env);
    } catch (e) {
      return { ok: false, error: `${(e as Error).message} Paste the routine's token again to save it.` };
    }
  }
  const token = input.token?.trim() || kept;
  if (input.format === "claude_routine" && !(token && CLAUDE_ROUTINE_TOKEN.test(token)))
    return {
      ok: false,
      error: "Paste the routine's token. It starts with sk-ant-oat01-.",
    };

  const secret = input.format === "signed_json" ? SECRET_PREFIX + randomBytes(24).toString("base64url") : null;
  // A secret sealed under a SECRETS_KEY that is gone or changed can't be kept: saving again mints a new one.
  let keptSecret: string | null = null;
  if (existing?.secret) {
    try {
      openSecret(existing.secret, sealedFor(key.key_id, "secret"), env);
      keptSecret = existing.secret;
    } catch {
      keptSecret = null;
    }
  }
  const values = {
    key_id: key.key_id,
    url: new URL(input.url.trim()).href,
    format: input.format,
    // Sealed under SECRETS_KEY when it is set; a secret already sealed stays as it is.
    secret: sealSecret(secret ?? keptSecret ?? SECRET_PREFIX + randomBytes(24).toString("base64url"), sealedFor(key.key_id, "secret"), env),
    token: input.format === "claude_routine" && token ? sealSecret(token, sealedFor(key.key_id, "token"), env) : null,
    created_by: input.actor_id,
    created_at: new Date().toISOString(),
    failures: 0,
    disabled_at: null,
    disabled_reason: null,
  };
  const hook = existing
    ? db.update(agent_hooks).set(values).where(eq(agent_hooks.hook_id, existing.hook_id)).returning().get()
    : db.insert(agent_hooks).values(values).returning().get();
  event(db, "agent_hook.set", input.actor_id, hook.hook_id, {
    key: key.name,
    format: hook.format,
    host: new URL(hook.url).host,
  });
  return { ok: true, hook, secret };
}

export function removeHook(db: Db, key_id: string, actor_id: string): boolean {
  const hook = db.select().from(agent_hooks).where(eq(agent_hooks.key_id, key_id)).get();
  if (!hook) return false;
  db.delete(agent_deliveries)
    .where(and(eq(agent_deliveries.hook_id, hook.hook_id), eq(agent_deliveries.status, "pending")))
    .run();
  db.delete(agent_hooks).where(eq(agent_hooks.hook_id, hook.hook_id)).run();
  event(db, "agent_hook.removed", actor_id, hook.hook_id, { key_id });
  return true;
}

export function hookFor(db: Db, key_id: string): HookRow | null {
  return db.select().from(agent_hooks).where(eq(agent_hooks.key_id, key_id)).get() ?? null;
}

/** Where a hook's sealed value belongs: a value copied to another column or key doesn't open. */
const sealedFor = (key_id: string, column: "secret" | "token") => `agent_hooks.${column}:${key_id}`;

/**
 * A hook's signing secret and routine token as they are, for signing a post or a hint.
 * Stored before SECRETS_KEY was set, or sealed by the first version (enc:v1), they are sealed now,
 * on this first read. Throws SecretUnavailable (a sentence) when they were sealed and the key is
 * gone or changed.
 */
export function hookSecrets(
  db: Db,
  hook: HookRow,
  env: Record<string, string | undefined> = process.env,
  opts: { seal?: boolean } = {},
): { secret: string; token: string | null } {
  const secret = openSecret(hook.secret, sealedFor(hook.key_id, "secret"), env);
  const token = hook.token ? openSecret(hook.token, sealedFor(hook.key_id, "token"), env) : null;
  // A page read passes seal: false, so rendering never writes; the next delivery seals.
  if (opts.seal !== false && (needsSeal(hook.secret, env) || (hook.token && needsSeal(hook.token, env)))) {
    const sealed = {
      secret: sealSecret(secret, sealedFor(hook.key_id, "secret"), env),
      token: token ? sealSecret(token, sealedFor(hook.key_id, "token"), env) : null,
    };
    db.update(agent_hooks).set(sealed).where(eq(agent_hooks.hook_id, hook.hook_id)).run();
    Object.assign(hook, sealed);
  }
  return { secret, token };
}

const isoWeekday = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
};

/** The next time after `after` that the wall clock in the team's zone (D-164) reads `at_time` on one of `days`. */
export function nextFireAt(at_time: string, days: readonly number[], after: Date): Date | null {
  if (!days.length) return null;
  for (let i = 0; i <= 8; i++) {
    const date = dayInZone(new Date(after.getTime() + i * DAY_MS), teamZone());
    if (!days.includes(isoWeekday(date))) continue;
    const at = zonedWallToUtc(date, at_time, teamZone());
    if (at > after) return at;
  }
  return null;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface SetRoutineInput {
  key_id: string;
  playbook: Playbook;
  at_time?: string | null;
  days?: number[] | null;
  actor_id: string;
}

/** Turns a playbook on for a key, or changes its time. Event routines start from now: nothing old wakes the agent. */
export function setRoutine(db: Db, input: SetRoutineInput, now = new Date()): { ok: true; routine: RoutineRow } | { ok: false; error: string } {
  const key = liveKey(db, input.key_id, now);
  if (!key) return { ok: false, error: "That key isn't live." };
  const spec = playbookSpec(input.playbook);
  let at_time: string | null = null;
  let days: number[] | null = null;
  let next_fire_at: string | null = null;
  let cursor_sequence: number | null = null;
  if (spec.wake_on === "schedule") {
    at_time = (input.at_time ?? spec.at_time ?? "").trim();
    if (!TIME.test(at_time)) return { ok: false, error: "Pick a time like 07:30." };
    days = [...new Set(input.days ?? spec.days ?? [])].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort();
    if (!days.length) return { ok: false, error: "Pick at least one day." };
    next_fire_at = nextFireAt(at_time, days, now)?.toISOString() ?? null;
  } else {
    cursor_sequence =
      db
        .select({ s: max(workflow_events.sequence) })
        .from(workflow_events)
        .get()?.s ?? 0;
  }
  const existing = db
    .select()
    .from(agent_routines)
    .where(and(eq(agent_routines.key_id, key.key_id), eq(agent_routines.playbook, input.playbook)))
    .get();
  const values = {
    key_id: key.key_id,
    playbook: input.playbook,
    wake_on: spec.wake_on,
    at_time,
    days,
    next_fire_at,
    created_by: input.actor_id,
  };
  const routine = existing
    ? db
        .update(agent_routines)
        .set({
          ...values,
          cursor_sequence: existing.cursor_sequence ?? cursor_sequence,
        })
        .where(eq(agent_routines.routine_id, existing.routine_id))
        .returning()
        .get()
    : db
        .insert(agent_routines)
        .values({ ...values, cursor_sequence })
        .returning()
        .get();
  event(db, "agent_routine.set", input.actor_id, routine.routine_id, {
    key: key.name,
    playbook: routine.playbook,
    at_time,
    days,
  });
  return { ok: true, routine };
}

export function removeRoutine(db: Db, key_id: string, playbook: Playbook, actor_id: string): boolean {
  const row = db
    .select()
    .from(agent_routines)
    .where(and(eq(agent_routines.key_id, key_id), eq(agent_routines.playbook, playbook)))
    .get();
  if (!row) return false;
  db.delete(agent_routines).where(eq(agent_routines.routine_id, row.routine_id)).run();
  event(db, "agent_routine.removed", actor_id, row.routine_id, {
    key_id,
    playbook,
  });
  return true;
}

export function routinesFor(db: Db, key_id: string): RoutineRow[] {
  return db.select().from(agent_routines).where(eq(agent_routines.key_id, key_id)).all();
}

export function recentDeliveries(db: Db, key_id: string, limit = 8): DeliveryRow[] {
  return db.select().from(agent_deliveries).where(eq(agent_deliveries.key_id, key_id)).orderBy(desc(agent_deliveries.created_at)).limit(limit).all();
}

export interface WakeEventView {
  sequence: number;
  type: string;
  label: string;
  at: string;
  rfp_id: string | null;
  object_type: string | null;
  object_id: string | null;
}

export interface WakePayload extends Record<string, unknown> {
  type: "rfx.wake";
  delivery_id: string;
  sent_for: string;
  agent: string;
  on_behalf_of: string;
  playbook: { name: Playbook; title: string; instructions: string } | null;
  events: WakeEventView[];
  more_events: boolean;
  links: { app: string | null; mcp: string | null };
  test?: true;
}

/** Where the site lives, for links in a wake-up. Railway names its public domain; APP_URL overrides. */
export function siteUrl(env: Record<string, string | undefined> = process.env): string | null {
  if (env.APP_URL) return env.APP_URL.replace(/\/+$/, "");
  return env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : null;
}

function enqueue(
  db: Db,
  hook: HookRow,
  key: AgentKeyRow,
  routine: RoutineRow | null,
  dedupe_key: string,
  parts: { events: WakeEventView[]; more: boolean; test?: boolean },
  now: Date,
  env: Record<string, string | undefined>,
) {
  const delivery_id = crypto.randomUUID();
  const spec = routine ? playbookSpec(routine.playbook) : null;
  const site = siteUrl(env);
  const payload: WakePayload = {
    type: "rfx.wake",
    delivery_id,
    sent_for: routine ? (routine.wake_on === "schedule" ? "schedule" : routine.wake_on) : "test",
    agent: key.name,
    on_behalf_of: key.on_behalf_of,
    playbook: spec
      ? {
          name: spec.playbook,
          title: spec.title,
          instructions: instructionsOf(spec),
        }
      : null,
    events: parts.events,
    more_events: parts.more,
    links: {
      app: site ? `${site}/today` : null,
      mcp: site ? `${site}/api/mcp` : null,
    },
    ...(parts.test ? { test: true as const } : {}),
  };
  db.insert(agent_deliveries)
    .values({
      delivery_id,
      hook_id: hook.hook_id,
      key_id: key.key_id,
      routine_id: routine?.routine_id ?? null,
      playbook: routine?.playbook ?? null,
      dedupe_key,
      payload,
      next_attempt_at: now.toISOString(),
    })
    .onConflictDoNothing()
    .run();
}

/** A person's "Send a test" in Settings. */
export function sendTest(db: Db, key_id: string, now = new Date(), env: Record<string, string | undefined> = process.env): { ok: boolean; error?: string } {
  const key = liveKey(db, key_id, now);
  const hook = key ? hookFor(db, key.key_id) : null;
  if (!key || !hook) return { ok: false, error: "Set a wake address first." };
  if (hook.disabled_at)
    return {
      ok: false,
      error: "That address is off after too many failures. Save it again to turn it back on.",
    };
  enqueue(db, hook, key, null, `test:${crypto.randomUUID()}`, { events: [], more: false, test: true }, now, env);
  return { ok: true };
}

type EventRow = typeof workflow_events.$inferSelect;

/** Events of the right type that still aren't what the routine waits for are dropped here. */
function wakeFilter(db: Db, wake_on: WakeEvent, key: AgentKeyRow, rows: EventRow[]): EventRow[] {
  if (wake_on === "request_decided") {
    // Only this agent's own requests wake it.
    const ids = rows.map((r) => r.related_object_id).filter((x): x is string => !!x);
    const own = new Set(
      ids.length
        ? db
            .select({ id: agent_requests.request_id })
            .from(agent_requests)
            .where(and(inArray(agent_requests.request_id, ids), eq(agent_requests.agent_name, key.name)))
            .all()
            .map((r) => r.id)
        : [],
    );
    return rows.filter((r) => r.related_object_id && own.has(r.related_object_id));
  }
  if (wake_on === "addendum_arrived") {
    // A file captured with the package, before its questions were read, is not an addendum.
    return rows.filter((r) => {
      // A file taken off the package (Undo of adding it) wakes nobody.
      if (!r.rfp_id || (r.related_object_id && removedFile(db, r.related_object_id))) return false;
      const first = db.select({ at: requirements.created_at }).from(requirements).where(eq(requirements.rfp_id, r.rfp_id)).orderBy(asc(requirements.created_at)).get();
      return !!first && first.at < r.event_at;
    });
  }
  if (wake_on === "all_approved") {
    // One wake per RFP, and only while every question is still done (D-480).
    const last = new Map<string, EventRow>();
    for (const r of rows) if (r.rfp_id) last.set(r.rfp_id, r);
    return [...last.values()].filter((r) => {
      const { questions, done } = doneCounts(db, r.rfp_id!);
      return questions > 0 && done === questions;
    });
  }
  return rows;
}

function eventsAfter(db: Db, routine: RoutineRow, key: AgentKeyRow, now: Date): { events: WakeEventView[]; more: boolean; last: number } {
  const types = WAKE_EVENT_TYPES[routine.wake_on as Exclude<WakeEvent, "schedule">];
  const after = routine.cursor_sequence ?? 0;
  const rows = db
    .select()
    .from(workflow_events)
    .where(and(gt(workflow_events.sequence, after), inArray(workflow_events.event_type, types)))
    .orderBy(asc(workflow_events.sequence))
    .limit(200)
    .all();
  let mine = rows.length ? wakeFilter(db, routine.wake_on as WakeEvent, key, rows) : rows;
  // After a long pause (the switch was off, the server was down) old events don't wake the agent.
  const cutoff = new Date(now.getTime() - DAY_MS).toISOString();
  mine = mine.filter((r) => r.event_at >= cutoff);
  // D-132: nothing on a practice RFP wakes an agent.
  const practice = practiceIds(db);
  if (practice.size) mine = mine.filter((r) => !r.rfp_id || !practice.has(r.rfp_id));
  const last = rows.length ? rows[rows.length - 1].sequence : after;
  const events = mine.slice(0, EVENTS_PER_WAKE).map((r) => ({
    sequence: r.sequence,
    type: r.event_type,
    label: eventLabel(r.event_type),
    at: r.event_at,
    rfp_id: r.rfp_id,
    object_type: r.related_object_type,
    object_id: r.related_object_id,
  }));
  return { events, more: mine.length > EVENTS_PER_WAKE, last };
}

/**
 * One pass over every routine. Due schedules and new events become one delivery each (events
 * are batched per routine). A key that isn't live, or has no working address, still moves its
 * routines forward, so turning an address on later doesn't replay the past.
 */
export function runRoutines(db: Db, now = new Date(), env: Record<string, string | undefined> = process.env): { queued: number } {
  let queued = 0;
  for (const routine of db.select().from(agent_routines).all()) {
    const key = liveKey(db, routine.key_id, now);
    const hook = key ? hookFor(db, routine.key_id) : null;
    const canSend = !!(key && hook && !hook.disabled_at);

    if (routine.wake_on === "schedule") {
      if (!routine.next_fire_at || routine.next_fire_at > now.toISOString()) continue;
      const next = routine.at_time && routine.days ? nextFireAt(routine.at_time, routine.days, now) : null;
      if (canSend) {
        enqueue(db, hook!, key!, routine, `${routine.routine_id}:${routine.next_fire_at}`, { events: [], more: false }, now, env);
        queued++;
      }
      db.update(agent_routines)
        .set({
          next_fire_at: next?.toISOString() ?? null,
          ...(canSend ? { last_fired_at: now.toISOString() } : {}),
        })
        .where(eq(agent_routines.routine_id, routine.routine_id))
        .run();
      continue;
    }

    if (!key) continue;
    const { events, more, last } = eventsAfter(db, routine, key, now);
    if (last === routine.cursor_sequence) continue;
    if (canSend && events.length) {
      enqueue(db, hook!, key, routine, `${routine.routine_id}:${last}`, { events, more }, now, env);
      queued++;
    }
    db.update(agent_routines)
      .set({
        cursor_sequence: last,
        ...(canSend && events.length ? { last_fired_at: now.toISOString() } : {}),
      })
      .where(eq(agent_routines.routine_id, routine.routine_id))
      .run();
  }
  return { queued };
}
