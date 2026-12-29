import { diffWords } from "diff";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DiffPart } from "@/lib/export/changes-view";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { withoutReversed } from "@/lib/actions/reverse";
import { actorName } from "@/lib/shell/people";

/**
 * D-393: the rows whose words a person changed, from the record (`requirement.edited` with the words in `changed`).
 * Type, level, owner and the other fields write the same event and do not count, nor do Split and Join, which cut or
 * join the file's words without changing them; an edit Undo took back reads as never made. Ask counts when it changed
 * the words for a person, and says so. A row edited back to the file's own words reads as not changed. A row typed by
 * hand has no file words to differ from, so the caller leaves it out of `current`. A row whose words a person changed
 * and that was then split or joined keeps its mark, but its file words are no longer one passage, so it has no Before.
 */
export interface WordsChange {
  /** Who changed the words last, and when. */
  by: string;
  at: string;
  /** Set when the last change came through Ask. */
  with_ask: boolean;
  /** How many times the words changed. */
  times: number;
  /** The words before the first change: the file's own words. Null when a Split or Join came after the change. */
  before: string | null;
  /** The words before against the words now, word by word, for the row's detail; empty when `before` is null. */
  parts: DiffPart[];
}

/** D-521: whether a `requirement.edited` is a re-read's own, written when it moved Signet's draft onto a row with other words (`carried_from`). Not a person's change. */
export const byReread = (metadata: unknown): boolean => typeof (metadata as { carried_from?: unknown } | null)?.carried_from === "string";

type Meta = { changed?: unknown; split_into?: unknown; joined?: unknown; via?: unknown; before?: { requirement_text?: unknown }; after?: { requirement_text?: unknown } };

/** Each row's word changes, by row id, for the rows whose words differ from the file's now. */
export function wordsChanged(db: Db, rfp_id: string, current: ReadonlyMap<string, string>, roster?: Map<string, string>, only?: readonly string[]): Map<string, WordsChange> {
  const events = withoutReversed(
    db
      .select({ event_id: workflow_events.event_id, id: workflow_events.related_object_id, actor_id: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
      .from(workflow_events)
      .where(and(eq(workflow_events.rfp_id, rfp_id), eq(workflow_events.event_type, "requirement.edited"), only ? inArray(workflow_events.related_object_id, [...only]) : undefined))
      .orderBy(asc(workflow_events.sequence))
      .all(),
  );
  const out = new Map<string, WordsChange>();
  for (const e of events) {
    const m = (e.metadata ?? {}) as Meta;
    if (!e.id || !Array.isArray(m.changed) || !m.changed.includes("requirement_text")) continue;
    // D-521: a re-read that carried Signet's draft onto the reader's new words is not a person's change.
    if (byReread(m)) continue;
    // A Split or Join keeps the file's words, so it is not a change; after a person's change it cuts or joins their words
    // with other rows', so the words before are no longer this row's file words and the row loses its Before.
    if (m.split_into || m.joined) {
      const was = out.get(e.id);
      if (was) was.before = null;
      continue;
    }
    const before = typeof m.before?.requirement_text === "string" ? m.before.requirement_text : null;
    const after = typeof m.after?.requirement_text === "string" ? m.after.requirement_text : null;
    if (before === null || after === null || same(before, after)) continue;
    const was = out.get(e.id);
    out.set(e.id, { by: actorName(e.actor_id, roster), at: e.at, with_ask: m.via === "ask", times: (was?.times ?? 0) + 1, before: was ? was.before : before, parts: [] });
  }
  for (const [id, c] of out) {
    const now = current.get(id);
    if (now === undefined || (c.before !== null && same(now, c.before))) out.delete(id);
    else if (c.before !== null) c.parts = diffWords(c.before, now).map((d) => ({ kind: d.added ? "add" : d.removed ? "del" : "same", text: d.value }));
  }
  return out;
}

const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
