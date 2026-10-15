import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import type { ASK_FLAG_LABEL } from "@/lib/domain/enums";
import { accounts, ask_conversations, ask_parts, ask_turn_flags, ask_turns, people, rfp_opportunities } from "@/lib/domain/schema";
import { clipAtWord } from "@/lib/text/clip";
import { actorName } from "@/lib/shell/people";
import { scrub } from "./store";
import { NOTE_MAX, type TurnFlag } from "./flag-shape";
import { questionOf } from "./trace";

/**
 * "This was wrong." A person flags one of their own finished turns, with an optional line of what
 * was wrong. The flag is theirs to make and to take back; it shows that question and Ask's answer to
 * a super admin on Settings › System, who calls it a real miss or fine. It is saved beside the turn
 * and never sent to a model, never read into a later turn, and never changes the turn.
 */

export { NOTE_MAX, type TurnFlag };
export type FlagLabel = (typeof ASK_FLAG_LABEL)[number];

/** A turn that finished with an answer to judge. A failed or running turn has none. */
const FLAGGABLE = new Set<string>(["done", "stopped"]);

const mineTurn = (db: Db, p: Pick<Principal, "actor_id">, turn_id: string) => {
  const turn = db
    .select({ status: ask_turns.status, owner: ask_conversations.actor_id })
    .from(ask_turns)
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .where(eq(ask_turns.turn_id, turn_id))
    .get();
  return turn && turn.owner === p.actor_id ? turn : null;
};

/** Flags a turn of the person's, or changes the line on a flag they made (which puts it back in the queue to look at). */
export function flagTurn(db: Db, p: Principal, turn_id: string, note: string | null, now: Date = new Date()): { ok: true; flag: TurnFlag } | ActionRefusal {
  const turn = mineTurn(db, p, turn_id);
  if (!turn) return refusal("turn_missing");
  if (!FLAGGABLE.has(turn.status)) return refusal("flag_unfinished");
  const line = scrub(note ?? "")
    .trim()
    .replace(/\s+/g, " ");
  if (line.length > NOTE_MAX) return refusal("flag_note_long");
  const saved = line || null;
  db.insert(ask_turn_flags)
    .values({
      turn_id,
      actor_id: p.actor_id,
      note: saved,
      flagged_at: now.toISOString(),
    })
    .onConflictDoUpdate({
      target: ask_turn_flags.turn_id,
      set: { note: saved, label: null, labeled_by: null, labeled_at: null },
    })
    .run();
  return { ok: true, flag: { note: saved } };
}

/** Takes the person's flag back. Taking back one that isn't there is fine. */
export function unflagTurn(db: Db, p: Principal, turn_id: string): { ok: true } | ActionRefusal {
  if (!mineTurn(db, p, turn_id)) return refusal("turn_missing");
  db.delete(ask_turn_flags).where(eq(ask_turn_flags.turn_id, turn_id)).run();
  return { ok: true };
}

/** The person's own flags among these turns, for the panel. */
export function flagViews(db: Db, p: Pick<Principal, "actor_id">, turn_ids: readonly string[]): Record<string, TurnFlag> {
  if (!turn_ids.length) return {};
  const rows = db
    .select({ turn_id: ask_turn_flags.turn_id, note: ask_turn_flags.note })
    .from(ask_turn_flags)
    .where(and(inArray(ask_turn_flags.turn_id, [...turn_ids]), eq(ask_turn_flags.actor_id, p.actor_id)))
    .all();
  return Object.fromEntries(rows.map((r) => [r.turn_id, { note: r.note }]));
}

/** A super admin's call on a flagged turn: a real miss, fine, or (null) not looked at. */
export function labelFlag(db: Db, p: Pick<Principal, "actor_id">, turn_id: string, label: FlagLabel | null, now: Date = new Date()): { ok: true } | ActionRefusal {
  const changed = db
    .update(ask_turn_flags)
    .set(label ? { label, labeled_by: p.actor_id, labeled_at: now.toISOString() } : { label: null, labeled_by: null, labeled_at: null })
    .where(eq(ask_turn_flags.turn_id, turn_id))
    .run().changes;
  return changed ? { ok: true } : refusal("turn_missing");
}

/** The answer's words: Ask's text parts, in order, and nothing a tool returned. */
function answerOf(parts: unknown[]): string {
  return parts
    .filter(
      (p): p is { type: "text"; text: string } => !!p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string",
    )
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join("\n\n");
}

export interface FlaggedTurn {
  turn_id: string;
  flagged_at: string;
  person: string;
  note: string | null;
  label: FlagLabel | null;
  rfp: {
    rfp_id: string;
    rfp_name: string;
    issuer_name: string;
    solicitation_number: string | null;
  } | null;
  /** The page's path, without its query. */
  path: string | null;
  question: string;
  answer: string;
  /** Tools Ask called, by name with how many calls, so a reviewer sees what it read or tried. */
  tools: Array<{ tool: string; calls: number }>;
}

/** Longest answer shown on the list; the script writes the rest. */
const ANSWER_SHOWN = 1_500;

/** The flagged turns, newest first; `open` leaves out the ones a super admin has labeled. Who may read them is the caller's rule. */
export function flaggedTurns(db: Db, opts: { open?: boolean; limit?: number } = {}): FlaggedTurn[] {
  const rows = db
    .select({
      turn_id: ask_turn_flags.turn_id,
      flagged_at: ask_turn_flags.flagged_at,
      actor_id: ask_turn_flags.actor_id,
      note: ask_turn_flags.note,
      label: ask_turn_flags.label,
      path: sql<string | null>`json_extract(${ask_turns.context}, '$.path')`,
      owner_name: people.name,
      actor_name: sql<string | null>`(SELECT p.name FROM ${accounts} a JOIN ${people} p ON p.person_id = a.person_id WHERE a.actor_id = ${ask_turn_flags.actor_id})`,
      rfp_id: ask_conversations.rfp_id,
      rfp_name: rfp_opportunities.rfp_name,
      issuer_name: rfp_opportunities.issuer_name,
      solicitation_number: rfp_opportunities.solicitation_number,
    })
    .from(ask_turn_flags)
    .innerJoin(ask_turns, eq(ask_turns.turn_id, ask_turn_flags.turn_id))
    .innerJoin(ask_conversations, eq(ask_conversations.conversation_id, ask_turns.conversation_id))
    .leftJoin(people, eq(people.person_id, ask_conversations.person_id))
    .leftJoin(rfp_opportunities, eq(rfp_opportunities.rfp_id, ask_conversations.rfp_id))
    .where(opts.open ? isNull(ask_turn_flags.label) : undefined)
    .orderBy(desc(ask_turn_flags.flagged_at), desc(ask_turn_flags.turn_id))
    .limit(opts.limit ?? 100)
    .all();
  if (!rows.length) return [];
  const parts = db
    .select({
      turn_id: ask_parts.turn_id,
      role: ask_parts.role,
      part: ask_parts.part,
    })
    .from(ask_parts)
    .where(
      inArray(
        ask_parts.turn_id,
        rows.map((r) => r.turn_id),
      ),
    )
    .orderBy(ask_parts.turn_id, ask_parts.ordinal)
    .all();
  return rows.map((r) => {
    const mine = parts.filter((x) => x.turn_id === r.turn_id);
    const assistant = mine.filter((x) => x.role === "assistant").map((x) => x.part);
    const calls = new Map<string, number>();
    for (const p of assistant) {
      const type = (p as { type?: unknown }).type;
      if (typeof type === "string" && type.startsWith("tool-")) calls.set(type.slice(5), (calls.get(type.slice(5)) ?? 0) + 1);
    }
    const tools = [...calls].map(([tool, n]) => ({ tool, calls: n }));
    return {
      turn_id: r.turn_id,
      flagged_at: r.flagged_at,
      person: r.actor_name ?? r.owner_name ?? actorName(r.actor_id),
      note: r.note,
      label: r.label,
      rfp:
        r.rfp_id && r.rfp_name
          ? {
              rfp_id: r.rfp_id,
              rfp_name: r.rfp_name,
              issuer_name: r.issuer_name ?? "",
              solicitation_number: r.solicitation_number,
            }
          : null,
      path: r.path ? r.path.split(/[?#]/)[0] : null,
      question: questionOf(mine.filter((x) => x.role === "user").map((x) => x.part)) ?? "",
      answer: clipAtWord(answerOf(assistant), ANSWER_SHOWN),
      tools,
    };
  });
}

/** How many flagged answers no super admin has looked at yet. */
export function openFlagCount(db: Db): number {
  return (
    db
      .select({ n: sql<number>`count(*)` })
      .from(ask_turn_flags)
      .where(isNull(ask_turn_flags.label))
      .get()?.n ?? 0
  );
}
