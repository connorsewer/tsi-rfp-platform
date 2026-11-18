import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, max, notExists, sql } from "drizzle-orm";
import type { UIMessage } from "ai";
import type { Principal } from "@/lib/actions/principal";
import { keptOutcome } from "@/lib/actions/calls";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { note, refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import type { ASK_SCOPE, ASK_TURN_STATUS, ModelTier } from "@/lib/domain/enums";
import type { WorkflowEventRow } from "@/lib/domain/events";
import { action_calls, ask_conversations, ask_parts, ask_turns, rfp_opportunities, workflow_events } from "@/lib/domain/schema";
import { FILES_PART } from "./file-part";
import { sourcesIn, type UntrustedSource } from "./untrusted";
import { MAX_RETRIES } from "./retry";
import { linkRfps } from "./conversation-rfps";
import type { Tx } from "@/lib/domain/tx";
import { swapColumn, type Swap } from "@/lib/people/words";
import { hiddenRfp } from "@/lib/shell/missing";
import { KEEP_DAYS } from "./keep";
import { DAY_MS } from "@/lib/time/day";

/**
 * D-199. Where Ask keeps what was said. A conversation belongs to one person and
 * only they read it. Each turn is saved at every step boundary, whole or not at all, in order and
 * once, so a restart in the middle of a step leaves the steps that finished and none of the one
 * that didn't. A running turn whose heartbeat goes quiet (an update replaced the process) is
 * closed as "Interrupted by an update" the next time its conversation is opened: it never resumes
 * on its own, and Continue is a new turn from the person. The model's history is built here, from
 * the saved turns, never from what a browser sends. Review links, invites and keys are taken out
 * of every part before it is saved, and turns are kept 90 days unless the conversation is pinned
 * or shared.
 */

export type Part = UIMessage["parts"][number];
export type Conversation = typeof ask_conversations.$inferSelect;
export type Turn = typeof ask_turns.$inferSelect;
export type SavedPart = typeof ask_parts.$inferSelect;
export type Ended = Exclude<(typeof ASK_TURN_STATUS)[number], "running">;
export type Busy = { ok: false; code: "busy"; message: string };

/** The route beats every minute while a turn runs; three quiet minutes means its process is gone. */
export const TURN_STALE_MS = 3 * 60_000;
export const INTERRUPTED = "Interrupted by an update";
/** Where a turn's saved context keeps the role its asker had then (never in the parts, so the model never reads it). */
export const ASKED_AS = "asked_as";
export { KEEP_DAYS };

/** The turns this process is running, which it never interrupts however late a beat is. */
const live = new WeakMap<Db, Set<string>>();
const liveIn = (db: Db) => {
  let set = live.get(db);
  if (!set) live.set(db, (set = new Set()));
  return set;
};

const iso = (d: Date = new Date()) => d.toISOString();

const SECRETS: ReadonlyArray<readonly [RegExp, string]> = [
  // A review link (`/r/`) or an invite (`/welcome/`) is a password in a URL.
  [/(\/(?:r|welcome)\/)[A-Za-z0-9_-]{16,}/g, "$1[link removed]"],
  // An agent key (`rfx_`, keys.ts), a hook's signing secret (`whsec_`, routines.ts), a provider key (`sk-`).
  [/\b(?:rfx_|whsec_|sk-)[A-Za-z0-9_-]{16,}/g, "[key removed]"],
];

/** A copy with every review link token, invite token and key in its strings taken out. */
export function scrub<T>(value: T): T {
  if (typeof value === "string") return SECRETS.reduce((s, [re, to]) => s.replace(re, to), value as string) as T;
  if (Array.isArray(value)) return value.map(scrub) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)])) as T;
  return value;
}

export function openConversation(
  db: Db,
  principal: Principal,
  input: { scope: (typeof ASK_SCOPE)[number]; rfp_id?: string | null; title?: string | null },
): { ok: true; conversation: Conversation } | ActionRefusal {
  const rfp_id = input.rfp_id ?? null;
  if (input.scope === "rfp") {
    if (!rfp_id) return refusal("conversation_needs_rfp");
    // D-132: someone else's practice RFP is one that can't be found.
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get() || hiddenRfp(db, rfp_id, principal.actor_id)) return refusal("conversation_rfp_missing");
  } else if (rfp_id) return refusal("conversation_one_rfp");
  const conversation = db
    .insert(ask_conversations)
    .values({ person_id: principal.person_id, actor_id: principal.actor_id, scope: input.scope, rfp_id, title: input.title?.trim() || null })
    .returning()
    .get();
  return { ok: true, conversation };
}

/** The conversation, when it is this person's. Anyone else, a super admin included, gets nothing (they see the trace, never the words). */
function owned(db: Db, principal: Principal, conversation_id: string): Conversation | null {
  const c = db.select().from(ask_conversations).where(eq(ask_conversations.conversation_id, conversation_id)).get();
  return c && c.actor_id === principal.actor_id ? c : null;
}

const notYours = () => refusal("conversation_missing");

/**
 * Starts a turn with the person's message, as step 0. One turn runs per conversation at a time;
 * the database holds that across processes too. The turn's id is the correlation id of everything
 * it does.
 */
export function startTurn(
  db: Db,
  principal: Principal,
  input: { conversation_id: string; message: Part[]; tier: ModelTier; context?: Record<string, unknown>; replaces_turn_id?: string | null; now?: Date },
): { ok: true; turn_id: string; ordinal: number } | ActionRefusal | Busy {
  const conversation = owned(db, principal, input.conversation_id);
  if (!conversation) return notYours();
  if (!input.message.length) return refusal("message_empty");
  const now = input.now ?? new Date();
  interruptStale(db, { now, conversation_id: conversation.conversation_id });
  if (input.replaces_turn_id) {
    const replaced = db.select().from(ask_turns).where(eq(ask_turns.turn_id, input.replaces_turn_id)).get();
    if (!replaced || replaced.conversation_id !== conversation.conversation_id || replaced.status === "running")
      return refusal("edit_unfinished");
  }
  maybePrune(db, now);

  const turn_id = `ask.${principal.actor_id}.${randomUUID()}`;
  const busy: Busy = { ok: false, code: "busy", message: note("busy_answering") };
  try {
    const ordinal = db.transaction((tx) => {
      if (tx.select({ id: ask_turns.turn_id }).from(ask_turns).where(and(eq(ask_turns.conversation_id, conversation.conversation_id), eq(ask_turns.status, "running"))).get()) return null;
      const last = tx.select({ n: max(ask_turns.ordinal) }).from(ask_turns).where(eq(ask_turns.conversation_id, conversation.conversation_id)).get()?.n;
      const ordinal = last == null ? 0 : last + 1;
      tx.insert(ask_turns)
        .values({
          turn_id,
          conversation_id: conversation.conversation_id,
          ordinal,
          actor_id: principal.actor_id,
          tier: input.tier,
          // The role it was asked under, so a shared copy opens only to readers who would see what its pages showed then.
          context: scrub({ ...(input.context ?? {}), [ASKED_AS]: principal.role }),
          replaces_turn_id: input.replaces_turn_id ?? null,
          started_at: iso(now),
          heartbeat_at: iso(now),
        })
        .run();
      tx.insert(ask_parts)
        .values(input.message.map((part, i) => ({ turn_id, role: "user" as const, step: 0, ordinal: i, part: scrub(part) as Record<string, unknown>, created_at: iso(now) })))
        .run();
      tx.update(ask_conversations).set({ updated_at: iso(now) }).where(eq(ask_conversations.conversation_id, conversation.conversation_id)).run();
      // D-218: the names of files the person attached came with the files, from outside TSI, so the message marks its conversation.
      if (sourcesIn(input.message.filter((p) => p.type === FILES_PART)).length)
        tx.update(ask_conversations)
          .set({ marked_at: iso(now) })
          .where(and(eq(ask_conversations.conversation_id, conversation.conversation_id), isNull(ask_conversations.marked_at)))
          .run();
      // The RFP the message was sent from, and the records pinned to it, are RFPs this conversation touched.
      linkRfps(tx, conversation.conversation_id, input.message, input.context, iso(now));
      return ordinal;
    });
    if (ordinal === null) return busy;
    liveIn(db).add(turn_id);
    return { ok: true, turn_id, ordinal };
  } catch (err) {
    // Another process started a turn between the check and the write.
    if (/UNIQUE constraint failed: ask_turns\.conversation_id/.test(String(err))) return busy;
    throw err;
  }
}

/**
 * Retry resumes a failed turn rather than starting it again: the same turn,
 * from the last step it saved, so what it already did stays its history and nothing it did runs
 * twice. Only its maker may, only on a turn that failed and is still the latest in its
 * conversation, and at most `MAX_RETRIES` times. The claim is one update, so two presses, or a
 * Retry racing a new message, can't both resume it; the database's one-running-turn rule holds too.
 * The turn's page, selection and questions are its own, as saved; a Retry carries nothing else.
 *
 * Keep going carries a paused turn on the same way, Retry's cousin: the turn's own status
 * says which it is. A paused turn is claimed by the same one update, with no count and no limit (a
 * person presses it each time); it goes on to the next line (turn.ts `nextLine`). A pause has no
 * heartbeat to go stale: the sweep takes only running turns, so a long pause stays paused.
 */
export function resumeTurn(db: Db, principal: Principal, turn_id: string, now: Date = new Date()): { ok: true; turn: Turn; from: "failed" | "paused" } | ActionRefusal | Busy {
  const row = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!row || row.actor_id !== principal.actor_id || !owned(db, principal, row.conversation_id)) return refusal("turn_missing");
  interruptStale(db, { now, conversation_id: row.conversation_id });
  // Decided by the turn's status before the claim: one already running was claimed by another press, or never stopped.
  const status = db.select({ status: ask_turns.status }).from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get()?.status;
  if (status === "running") return { ok: false, code: "busy", message: note("busy_working") };
  const from = status === "paused" ? "paused" : "failed";
  const latest = sql`${ask_turns.ordinal} = (select max(t.ordinal) from ask_turns t where t.conversation_id = ${row.conversation_id})`;
  const mine = and(eq(ask_turns.turn_id, turn_id), eq(ask_turns.actor_id, principal.actor_id), latest);
  let claimed: Turn | undefined;
  try {
    claimed =
      from === "paused"
        ? db
            .update(ask_turns)
            .set({ status: "running", note: null, finished_at: null, heartbeat_at: iso(now) })
            .where(and(mine, eq(ask_turns.status, "paused")))
            .returning()
            .get()
        : db
            .update(ask_turns)
            .set({ status: "running", retries: sql`${ask_turns.retries} + 1`, note: null, finished_at: null, heartbeat_at: iso(now) })
            .where(and(mine, eq(ask_turns.status, "failed"), lt(ask_turns.retries, MAX_RETRIES)))
            .returning()
            .get();
  } catch (err) {
    if (/UNIQUE constraint failed: ask_turns\.conversation_id/.test(String(err))) return { ok: false, code: "busy", message: note("busy_answering") };
    throw err;
  }
  if (!claimed) {
    const after = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get()!;
    if (after.status === "running") return { ok: false, code: "busy", message: note(from === "paused" ? "busy_continuing" : "busy_retrying") };
    if (from === "paused") return after.status === "paused" ? refusal("continue_moved_on") : refusal("continue_not_paused");
    if (after.status !== "failed") return refusal("retry_not_failed");
    if (after.retries >= MAX_RETRIES) return refusal("retry_max", { tries: MAX_RETRIES });
    return refusal("retry_moved_on");
  }
  liveIn(db).add(turn_id);
  db.update(ask_conversations).set({ updated_at: iso(now) }).where(eq(ask_conversations.conversation_id, claimed.conversation_id)).run();
  return { ok: true, turn: claimed, from };
}

/** What a call found only by its events did, as its tool would have said: the act and the events it wrote. Null when it can't say. */
export type LostOutcome = (act: string, events: WorkflowEventRow[]) => unknown;

/**
 * Before a resumed turn runs again, the act calls of its own that ran but never reached a saved
 * step are saved as the next step, so the model reads them as done and the panel shows them, and
 * no act runs a second time. Each comes back as its tool returned it, kept in the act's own call
 * row (`once`'s `keep`, lib/actions/calls.ts). A call whose row never landed (the process died
 * between the act's write and the row) is found by its events, which name the call (`call`,
 * lib/domain/events.ts), and `lost` says what it did. Only this turn's calls, and only its
 * maker's. One that ran marked marks the conversation. Returns how many it put back.
 */
export function restoreLost(db: Db, principal: Principal, turn_id: string, opts: { lost?: LostOutcome; now?: Date } = {}): number {
  const now = opts.now ?? new Date();
  const turn = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!turn || turn.actor_id !== principal.actor_id || turn.status !== "running") return 0;
  const prefix = `${turn_id}:`;
  const callOf = (key: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : "");
  const rows = db
    .select()
    .from(action_calls)
    .where(and(eq(action_calls.actor_id, principal.actor_id), sql`substr(${action_calls.idempotency_key}, 1, ${prefix.length}) = ${prefix}`))
    .all();
  // Every event an act wrote for a call of this turn, by call, in the order written.
  const written = new Map<string, WorkflowEventRow[]>();
  for (const e of db
    .select()
    .from(workflow_events)
    .where(and(eq(workflow_events.actor_id, principal.actor_id), sql`json_extract(${workflow_events.metadata}, '$.turn_id') = ${turn_id}`, sql`json_extract(${workflow_events.metadata}, '$.call.id') is not null`))
    .orderBy(asc(workflow_events.sequence))
    .all()) {
    const call = e.metadata.call as { id?: unknown; act?: unknown };
    if (typeof call.id !== "string" || typeof call.act !== "string" || !callOf(call.id)) continue;
    written.set(call.id, [...(written.get(call.id) ?? []), e]);
  }
  if (!rows.length && !written.size) return 0;
  const saved = new Set(
    db
      .select({ part: ask_parts.part })
      .from(ask_parts)
      .where(and(eq(ask_parts.turn_id, turn_id), eq(ask_parts.role, "assistant")))
      .all()
      .map((p) => (p.part as { toolCallId?: unknown }).toolCallId)
      .filter((id): id is string => typeof id === "string"),
  );
  type Lost = { toolCallId: string; tool: string; at: string; input: unknown; output: unknown };
  const lost: Lost[] = [];
  for (const row of rows) {
    const toolCallId = callOf(row.idempotency_key);
    const kept = keptOutcome(row.result) as { input?: unknown; output?: unknown } | undefined;
    if (toolCallId && kept && !saved.has(toolCallId)) lost.push({ toolCallId, tool: row.action, at: row.created_at, input: kept.input ?? {}, output: kept.output ?? null });
  }
  const rowed = new Set(rows.map((r) => r.idempotency_key));
  for (const [id, events] of written) {
    const toolCallId = callOf(id);
    if (rowed.has(id) || saved.has(toolCallId)) continue;
    const act = String((events[0].metadata.call as { act: string }).act);
    const output = opts.lost?.(act, events);
    if (output) lost.push({ toolCallId, tool: act, at: events[0].event_at, input: {}, output });
  }
  if (!lost.length) return 0;
  lost.sort((a, b) => a.at.localeCompare(b.at));
  const parts = [{ type: "step-start" } as Part, ...lost.map((k) => ({ type: `tool-${k.tool}`, toolCallId: k.toolCallId, state: "output-available", input: k.input, output: k.output }) as Part)];
  if (saveStep(db, turn_id, turn.steps + 1, parts, now) !== "saved") return 0;
  // An act that ran marked had read text from outside TSI in its lost step; the read itself was lost with it, so the mark is kept here.
  if (lost.some((k) => (k.output as { recorded?: { marked?: unknown } } | null)?.recorded?.marked === true))
    db.update(ask_conversations).set({ marked_at: iso(now) }).where(and(eq(ask_conversations.conversation_id, turn.conversation_id), isNull(ask_conversations.marked_at))).run();
  return lost.length;
}

/**
 * Saves step `step` of Ask's answer, whole: every part or none. A step already saved is not saved
 * again ("already"), a step can't skip one before it, and a turn that has ended takes no more
 * ("closed"), so a process that lost its turn to an update writes nothing into it. A saved step
 * counts as a beat, and one that carries untrusted text (`outside()`) marks the conversation.
 */
export function saveStep(db: Db, turn_id: string, step: number, parts: Part[], now: Date = new Date()): "saved" | "already" | "closed" {
  if (!Number.isInteger(step) || step < 1) throw new Error(`Step ${step} is not a step of an answer.`);
  return db.transaction((tx) => {
    const claimed = tx
      .update(ask_turns)
      .set({ steps: step, heartbeat_at: iso(now) })
      .where(and(eq(ask_turns.turn_id, turn_id), eq(ask_turns.status, "running"), eq(ask_turns.steps, step - 1)))
      .returning({ conversation_id: ask_turns.conversation_id })
      .get();
    if (claimed) {
      const last = tx.select({ n: max(ask_parts.ordinal) }).from(ask_parts).where(eq(ask_parts.turn_id, turn_id)).get()?.n ?? -1;
      if (parts.length)
        tx.insert(ask_parts)
          .values(parts.map((part, i) => ({ turn_id, role: "assistant" as const, step, ordinal: last + 1 + i, part: scrub(part) as Record<string, unknown>, created_at: iso(now) })))
          .run();
      // An RFP page the step read, or an RFP an act in it worked on.
      linkRfps(tx, claimed.conversation_id, parts, null, iso(now));
      // A step that read text from outside TSI marks its conversation, for good, before the next step runs.
      if (sourcesIn(parts).length)
        tx.update(ask_conversations)
          .set({ marked_at: iso(now) })
          .where(and(eq(ask_conversations.conversation_id, claimed.conversation_id), isNull(ask_conversations.marked_at)))
          .run();
      return "saved";
    }
    const turn = tx.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
    if (!turn) throw new Error(`No turn ${turn_id}.`);
    if (turn.steps >= step) return "already";
    if (turn.status !== "running") return "closed";
    throw new Error(`Step ${step} of ${turn_id} cannot be saved before step ${turn.steps + 1}.`);
  });
}

/** The running turn is alive. False once it has ended (stopped, or interrupted by an update): the route stops then. */
export function beat(db: Db, turn_id: string, now: Date = new Date()): boolean {
  return (
    db
      .update(ask_turns)
      .set({ heartbeat_at: iso(now) })
      .where(and(eq(ask_turns.turn_id, turn_id), eq(ask_turns.status, "running")))
      .run().changes === 1
  );
}

/** Ends a running turn. False when it had already ended, which leaves it as it was. */
export function endTurn(db: Db, turn_id: string, status: Ended, note: string | null = null, now: Date = new Date()): boolean {
  liveIn(db).delete(turn_id);
  const ended = db
    .update(ask_turns)
    .set({ status, note, finished_at: iso(now) })
    .where(and(eq(ask_turns.turn_id, turn_id), eq(ask_turns.status, "running")))
    .returning({ conversation_id: ask_turns.conversation_id })
    .get();
  if (ended) db.update(ask_conversations).set({ updated_at: iso(now) }).where(eq(ask_conversations.conversation_id, ended.conversation_id)).run();
  return !!ended;
}

/**
 * Running turns nobody has beaten for since `TURN_STALE_MS` ago, and that this process isn't
 * running, end as "Interrupted by an update". Run when a conversation opens or a turn starts, so
 * nothing needs to run at boot. Returns how many it closed.
 */
export function interruptStale(db: Db, opts: { now?: Date; conversation_id?: string; exclude?: ReadonlySet<string> } = {}): number {
  const now = opts.now ?? new Date();
  const exclude = opts.exclude ?? liveIn(db);
  const seen = sql<string>`coalesce(${ask_turns.heartbeat_at}, ${ask_turns.started_at})`;
  const stale = db
    .select({ turn_id: ask_turns.turn_id })
    .from(ask_turns)
    .where(and(eq(ask_turns.status, "running"), lt(seen, iso(new Date(now.getTime() - TURN_STALE_MS))), opts.conversation_id ? eq(ask_turns.conversation_id, opts.conversation_id) : undefined))
    .all()
    .map((t) => t.turn_id)
    .filter((id) => !exclude.has(id));
  if (!stale.length) return 0;
  return db
    .update(ask_turns)
    .set({ status: "interrupted", note: INTERRUPTED, finished_at: iso(now) })
    .where(and(inArray(ask_turns.turn_id, stale), eq(ask_turns.status, "running"), lt(seen, iso(new Date(now.getTime() - TURN_STALE_MS)))))
    .run().changes;
}

export type LoadedTurn = Turn & { parts: SavedPart[] };

/** Each turn's saved parts, in order, read in one go. */
function withParts(db: Db, turns: Turn[]): LoadedTurn[] {
  if (!turns.length) return [];
  const parts = db
    .select()
    .from(ask_parts)
    .where(
      inArray(
        ask_parts.turn_id,
        turns.map((t) => t.turn_id),
      ),
    )
    .orderBy(asc(ask_parts.turn_id), asc(ask_parts.ordinal))
    .all();
  return turns.map((t) => ({ ...t, parts: parts.filter((p) => p.turn_id === t.turn_id) }));
}

/**
 * A conversation with its turns and their parts, in order, for its owner only: every turn, or
 * the last `limit` before the turn `before`, with `earlier` saying whether older ones remain to
 * load by the first one's id. A `before` that isn't a turn of this conversation reads as none.
 */
export function loadConversation(
  db: Db,
  principal: Principal,
  conversation_id: string,
  opts: { now?: Date; before?: string | null; limit?: number } = {},
): { conversation: Conversation; turns: LoadedTurn[]; earlier: boolean } | null {
  const conversation = owned(db, principal, conversation_id);
  if (!conversation) return null;
  interruptStale(db, { now: opts.now, conversation_id });
  return turnsOf(db, conversation, opts);
}

/**
 * A conversation's turns as `loadConversation` reads them, for whoever the caller already let read
 * it: its owner, or a teammate it was shared with, through `sharedFor`, whose copy then goes
 * through `sharedTurns` and nothing else.
 */
export function turnsOf(db: Db, conversation: Conversation, opts: { before?: string | null; limit?: number } = {}): { conversation: Conversation; turns: LoadedTurn[]; earlier: boolean } {
  const { conversation_id } = conversation;
  const before = opts.before
    ? db
        .select({ ordinal: ask_turns.ordinal })
        .from(ask_turns)
        .where(and(eq(ask_turns.conversation_id, conversation_id), eq(ask_turns.turn_id, opts.before)))
        .get()?.ordinal
    : undefined;
  if (opts.before && before === undefined) return { conversation, turns: [], earlier: false };
  const where = and(eq(ask_turns.conversation_id, conversation_id), before === undefined ? undefined : lt(ask_turns.ordinal, before));
  if (opts.limit === undefined) return { conversation, turns: withParts(db, db.select().from(ask_turns).where(where).orderBy(asc(ask_turns.ordinal)).all()), earlier: false };
  // One more than asked says whether any are left.
  const newest = db
    .select()
    .from(ask_turns)
    .where(where)
    .orderBy(desc(ask_turns.ordinal))
    .limit(opts.limit + 1)
    .all();
  return { conversation, turns: withParts(db, newest.slice(0, opts.limit).reverse()), earlier: newest.length > opts.limit };
}

/**
 * One turn and its parts, for its owner only: how the panel comes back to a turn by its id after
 * a reload or a dropped stream. A turn whose process went away reads as
 * interrupted, as its conversation would.
 */
export function loadTurn(db: Db, principal: Principal, turn_id: string, opts: { now?: Date } = {}): LoadedTurn | null {
  const row = db.select({ conversation_id: ask_turns.conversation_id }).from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  if (!row || !owned(db, principal, row.conversation_id)) return null;
  interruptStale(db, { now: opts.now, conversation_id: row.conversation_id });
  const turn = db.select().from(ask_turns).where(eq(ask_turns.turn_id, turn_id)).get();
  return turn ? withParts(db, [turn])[0] : null;
}

/** This person's conversations, most recent first, for the panel's list. Nobody else's. */
export function conversationsFor(db: Db, principal: Pick<Principal, "actor_id">, limit = 30, { pinnedFirst = false } = {}): Conversation[] {
  // The rail lists pinned conversations first among the person's last few.
  const order = pinnedFirst ? [sql`${ask_conversations.pinned_at} is null`, desc(ask_conversations.updated_at)] : [desc(ask_conversations.updated_at)];
  return db.select().from(ask_conversations).where(eq(ask_conversations.actor_id, principal.actor_id)).orderBy(...order).limit(limit).all();
}

/** A tool call's part is history once it has an outcome; one cut off mid-call is left out, so the model never sees a call without its result. */
function settled(part: Part): boolean {
  if (part.type !== "dynamic-tool" && !part.type.startsWith("tool-")) return true;
  const state = (part as { state?: string }).state;
  return state === "output-available" || state === "output-error" || state === "output-denied";
}

/**
 * The model's messages for a conversation, built from what was saved: each turn's question and
 * the steps of its answer that finished. A question that was edited gives way to its new turn.
 */
export function historyFor(db: Db, principal: Principal, conversation_id: string): UIMessage[] | null {
  const loaded = loadConversation(db, principal, conversation_id);
  if (!loaded) return null;
  const replaced = new Set(loaded.turns.map((t) => t.replaces_turn_id).filter((id): id is string => !!id));
  const messages: UIMessage[] = [];
  for (const turn of loaded.turns) {
    if (replaced.has(turn.turn_id)) continue;
    const said = (role: "user" | "assistant") => turn.parts.filter((p) => p.role === role).map((p) => p.part as Part);
    messages.push({ id: `${turn.turn_id}:user`, role: "user", parts: said("user") });
    const answer = said("assistant").filter(settled);
    if (answer.length) messages.push({ id: `${turn.turn_id}:assistant`, role: "assistant", parts: answer });
  }
  return messages;
}

/** Whether a conversation has read text from outside TSI: marked for good, from the step that read it. */
export function isMarked(db: Db, conversation_id: string): boolean {
  return !!db.select({ at: ask_conversations.marked_at }).from(ask_conversations).where(eq(ask_conversations.conversation_id, conversation_id)).get()?.at;
}

/**
 * What text from outside TSI a conversation has read, each source once, for the line a marked
 * conversation's cards carry. Empty for a conversation that isn't marked, or isn't this person's.
 */
export function readFromOutside(db: Db, principal: Principal, conversation_id: string): Array<UntrustedSource | "unlabelled"> {
  const conversation = owned(db, principal, conversation_id);
  if (!conversation?.marked_at) return [];
  const parts = db
    .select({ role: ask_parts.role, part: ask_parts.part })
    .from(ask_parts)
    .innerJoin(ask_turns, eq(ask_turns.turn_id, ask_parts.turn_id))
    .where(eq(ask_turns.conversation_id, conversation_id))
    .orderBy(asc(ask_turns.ordinal), asc(ask_parts.step), asc(ask_parts.ordinal))
    .all();
  // What Ask read, and the names of files the person attached (D-218).
  const sources = sourcesIn(parts.filter((p) => p.role === "assistant" || p.part.type === FILES_PART).map((p) => p.part));
  // Turns pruned since it was marked took their parts with them; the mark stays.
  return sources.length ? sources : ["unlabelled"];
}

/** Everything a person said to Ask goes with them: their conversations, turns and parts. Erasure waits while one of their turns runs. */
export function forgetConversations(db: Db | Tx, person_id: string): number {
  return db.delete(ask_conversations).where(eq(ask_conversations.person_id, person_id)).run().changes;
}

/** The note a turn waiting on its person gets when erasure changed what it says. */
export const ENDED_BY_ERASURE = "Ended when a person was erased";

/**
 * Takes a person's name, email, phone and actor id out of everything Ask kept: conversation
 * titles, every saved part (Retry resumes from them), each turn's context (the text selected) and
 * note, and kept tool results. The erased person's own conversations are gone by then
 * (forgetConversations); a kept call filed under one of their turns takes the new turn id, uuid
 * kept, as the events and runs of that turn do. Ids, status, ordinals and times of other people's
 * turns stay. A turn still waiting on its person whose words changed ends, so nobody answers a
 * question that no longer says what it asked.
 */
export function replaceWords(db: Db | Tx, swaps: Swap[], now: Date = new Date()): { titles: number; parts: number; turns: number; calls: number; ended: number } {
  // A kept call is keyed by its turn (`<turn id>:<call>`): it takes the same new turn id as the events it wrote.
  const ids = swaps.filter((s) => s.kind === "ask");
  for (const column of ["idempotency_key", "correlation_id"]) swapColumn(db, { table: "action_calls", key: "idempotency_key", column, json: false }, ids);
  const titles = swapColumn(db, { table: "ask_conversations", key: "conversation_id", column: "title", json: false }, swaps).length;
  const partIds = swapColumn(db, { table: "ask_parts", key: "part_id", column: "part", json: true }, swaps);
  const turnIds = new Set([
    ...swapColumn(db, { table: "ask_turns", key: "turn_id", column: "context", json: true }, swaps),
    ...swapColumn(db, { table: "ask_turns", key: "turn_id", column: "note", json: false }, swaps),
  ]);
  const calls = swapColumn(db, { table: "action_calls", key: "idempotency_key", column: "result", json: true }, swaps).length;
  const touched = new Set(turnIds);
  if (partIds.length) for (const r of db.select({ t: ask_parts.turn_id }).from(ask_parts).where(inArray(ask_parts.part_id, partIds)).all()) touched.add(r.t);
  const ended = touched.size
    ? db
        .update(ask_turns)
        .set({ status: "stopped", note: ENDED_BY_ERASURE, finished_at: iso(now) })
        .where(and(inArray(ask_turns.turn_id, [...touched]), eq(ask_turns.status, "needs_you")))
        .run().changes
    : 0;
  return { titles, parts: partIds.length, turns: turnIds.size, calls, ended };
}

/**
 * Turns older than 90 days go, with their parts, unless their conversation is pinned or shared; a
 * running turn never does. A conversation left with no turns after 90 days goes too, and so do
 * tool-call results (`action_calls`) older than 90 days.
 */
export function prune(db: Db, now: Date = new Date()): { turns: number; conversations: number; calls: number } {
  const cutoff = iso(new Date(now.getTime() - KEEP_DAYS * DAY_MS));
  const prunable = db
    .select({ id: ask_conversations.conversation_id })
    .from(ask_conversations)
    .where(and(isNull(ask_conversations.pinned_at), isNull(ask_conversations.shared_at)));
  return db.transaction((tx) => {
    const turns = tx
      .delete(ask_turns)
      .where(and(lt(ask_turns.started_at, cutoff), sql`${ask_turns.status} != 'running'`, inArray(ask_turns.conversation_id, prunable)))
      .run().changes;
    const conversations = tx
      .delete(ask_conversations)
      .where(
        and(
          lt(ask_conversations.created_at, cutoff),
          isNull(ask_conversations.pinned_at),
          isNull(ask_conversations.shared_at),
          notExists(tx.select({ one: sql`1` }).from(ask_turns).where(eq(ask_turns.conversation_id, ask_conversations.conversation_id))),
        ),
      )
      .run().changes;
    const calls = tx.delete(action_calls).where(lt(action_calls.created_at, cutoff)).run().changes;
    return { turns, conversations, calls };
  });
}

const PRUNE_EVERY_MS = 60 * 60_000;
const prunedAt = new WeakMap<Db, number>();

/** Prunes at most once an hour per process, when a turn starts, so nothing runs on a timer. Reads the turn's clock. */
function maybePrune(db: Db, now: Date) {
  const at = now.getTime();
  if (at - (prunedAt.get(db) ?? 0) < PRUNE_EVERY_MS) return;
  prunedAt.set(db, at);
  prune(db, new Date(at));
}
