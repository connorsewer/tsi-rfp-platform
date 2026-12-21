import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { content_items, shipped_answers, workflow_events } from "@/lib/domain/schema";
import { txDb } from "@/lib/domain/tx";
import { decidedIds } from "./inbox";
import { pieceQuestion, QUESTION_MATCH, questionShare } from "./shipped";

/**
 * D-597. Re-match of the sent answers already in `shipped_answers` (decision 6): a rewording recorded before the match
 * fix, whose question does not ask what its entry's title names, goes back to a new answer, so it is no longer offered
 * as the entry's next version nor counted as sent with it. A live data change, so it runs in three steps from
 * `scripts/rematch-shipped.ts`: a dry run, an apply by a super admin, and a revert that puts every row back.
 * A row a person already decided (Update, Add or Not for the Library) is listed and never changed. A verbatim copy
 * ("same") stays: its words are the entry's, whatever the question.
 */

export const REMATCHED = "content.shipped_rematched";
export const REMATCH_REVERTED = "content.shipped_rematch_reverted";

export interface RematchRow {
  shipped_answer_id: string;
  buyer: string;
  question: string;
  entry_title: string;
  match: "newer" | "older";
  content_item_id: string;
  share: number;
}

export interface RematchPlan {
  /** Rows the apply would set to a new answer. */
  change: RematchRow[];
  /** Rows that fail the question match but a person already decided: listed, never changed. */
  decided: RematchRow[];
  /** Rewordings checked. */
  checked: number;
  /** Library entries that would lose at least one "sent in a bid". */
  entries: number;
  /** At other values of QUESTION_MATCH: rows changed, and rows a person took as Update that would be lost. */
  at: Array<{ threshold: number; removed: number; updates_lost: number; updates: number }>;
}

/** The candidate ids a person took as the entry's next version (Update). */
function takenAsUpdate(db: Db): Set<string> {
  const c = sql<string>`json_extract(${workflow_events.metadata}, '$.candidate')`;
  return new Set(db.select({ c }).from(workflow_events).where(and(eq(workflow_events.event_type, "content.edited"), sql`${c} like 'shipped_answer:%'`)).all().map((r) => r.c));
}

export function planRematch(db: Db, thresholds: readonly number[] = [0.1, QUESTION_MATCH, 0.25]): RematchPlan {
  const rows = db
    .select({ s: shipped_answers, title: content_items.title })
    .from(shipped_answers)
    .innerJoin(content_items, eq(content_items.content_item_id, shipped_answers.content_item_id))
    .where(and(isNotNull(shipped_answers.content_item_id), inArray(shipped_answers.match, ["newer", "older"])))
    .all()
    .map(({ s, title }) => ({
      shipped_answer_id: s.shipped_answer_id,
      buyer: s.buyer,
      question: pieceQuestion(s),
      entry_title: title,
      match: s.match as "newer" | "older",
      content_item_id: s.content_item_id!,
      share: Math.round(questionShare(title, pieceQuestion(s)) * 100) / 100,
    }));
  const decided = decidedIds(db);
  const updates = takenAsUpdate(db);
  const failing = rows.filter((r) => r.share < QUESTION_MATCH);
  const isDecided = (r: RematchRow) => decided.has(`shipped_answer:${r.shipped_answer_id}`);
  const change = failing.filter((r) => !isDecided(r));
  const updated = rows.filter((r) => updates.has(`shipped_answer:${r.shipped_answer_id}`));
  return {
    change,
    decided: failing.filter(isDecided),
    checked: rows.length,
    entries: new Set(change.map((r) => r.content_item_id)).size,
    at: thresholds.map((t) => ({ threshold: t, removed: rows.filter((r) => r.share < t && !isDecided(r)).length, updates_lost: updated.filter((r) => r.share < t).length, updates: updated.length })),
  };
}

/** The dry run's report, plain text for a terminal. */
export function rematchReport(plan: RematchPlan): string {
  const lines = [
    `Rewordings checked: ${plan.checked}.`,
    `--apply would set ${plan.change.length} to a new answer, across ${plan.entries} library entries.`,
    `${plan.decided.length} fail the question match but a person already decided them; they stay as they are.`,
    "",
    "At other question-match values (rows changed; of the rows a person took as Update, how many would be lost):",
    ...plan.at.map((a) => `  ${a.threshold.toFixed(2)}${a.threshold === QUESTION_MATCH ? " (chosen)" : ""}: ${a.removed} changed; ${a.updates_lost} of ${a.updates} updates lost`),
    "",
    "Rows --apply changes (question match, buyer, sent question, entry):",
    ...plan.change.map((r) => `  ${r.share.toFixed(2)}  ${r.buyer}  "${r.question.slice(0, 90)}"  →  "${r.entry_title.slice(0, 70)}"`),
  ];
  if (plan.decided.length) lines.push("", "Decided by a person, left as they are:", ...plan.decided.map((r) => `  ${r.share.toFixed(2)}  ${r.buyer}  "${r.question.slice(0, 90)}"  →  "${r.entry_title.slice(0, 70)}"`));
  return lines.join("\n");
}

export function applyRematch(db: Db, actor_id: string): { event_id: string; changed: number; entries: number } {
  return db.transaction((t) => {
    const tx = txDb(t);
    const plan = planRematch(tx);
    for (const r of plan.change) tx.update(shipped_answers).set({ match: "new", content_item_id: null }).where(eq(shipped_answers.shipped_answer_id, r.shipped_answer_id)).run();
    const e = recordEvent(tx, {
      correlation_id: randomUUID(),
      event_type: REMATCHED,
      actor_type: "system",
      actor_id,
      reason: `Re-match of sent answers (D-597): ${plan.change.length} set to a new answer.`,
      metadata: { question_match: QUESTION_MATCH, rows: plan.change.map((r) => ({ id: r.shipped_answer_id, match: r.match, content_item_id: r.content_item_id })) },
    });
    return { event_id: e.event_id, changed: plan.change.length, entries: plan.entries };
  });
}

/** Puts back every row an apply changed that is still as the apply left it. */
export function revertRematch(db: Db, event_id: string, actor_id: string): { ok: true; restored: number; skipped: number } | { ok: false; message: string } {
  const e = db.select().from(workflow_events).where(and(eq(workflow_events.event_id, event_id), eq(workflow_events.event_type, REMATCHED))).get();
  if (!e) return { ok: false, message: "No re-match with that event id." };
  const reverses = sql`json_extract(${workflow_events.metadata}, '$.reverses')`;
  if (db.select({ id: workflow_events.event_id }).from(workflow_events).where(and(eq(workflow_events.event_type, REMATCH_REVERTED), eq(reverses, event_id))).get()) return { ok: false, message: "That re-match is already reverted." };
  const rows = ((e.metadata as { rows?: Array<{ id: string; match: "newer" | "older"; content_item_id: string }> } | null)?.rows ?? []);
  // A row a person decided since the apply (Add, Not for the Library) stays as they left it.
  const decided = decidedIds(db);
  return db.transaction((t) => {
    const tx = txDb(t);
    let restored = 0;
    for (const r of rows) {
      if (decided.has(`shipped_answer:${r.id}`)) continue;
      const done = tx
        .update(shipped_answers)
        .set({ match: r.match, content_item_id: r.content_item_id })
        .where(and(eq(shipped_answers.shipped_answer_id, r.id), eq(shipped_answers.match, "new"), sql`${shipped_answers.content_item_id} is null`))
        .run().changes;
      restored += done;
    }
    recordEvent(tx, { correlation_id: e.correlation_id, event_type: REMATCH_REVERTED, actor_type: "system", actor_id, reason: `Reverted the re-match of sent answers: ${restored} put back.`, metadata: { reverses: event_id, restored } });
    return { ok: true as const, restored, skipped: rows.length - restored };
  });
}
