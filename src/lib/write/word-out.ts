import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { workflow_events } from "@/lib/domain/schema";
import { actorName } from "@/lib/shell/people";
import type { DocumentNote, DocumentSection } from "./document";

/**
 * Writer view W3: work on the proposal outside the app. A person takes some answers out to Word
 * (their sections, one section, or the whole draft), and the file comes back through the same
 * upload as every working copy (lib/export/upload.ts), each changed answer a proposed change.
 *
 * "Out with me" is a marker, not a lock: the download's event says which answers went out and
 * with whom, and the Document shows it on their sections until that person brings a file back.
 * A marker nobody closes lapses after OUT_DAYS, so a file forgotten on a laptop doesn't mark the
 * section for good.
 */

/** `WORD_DESK=on`, off by default: W3 ships dark until staging (D-104) has run a round trip. */
export function wordDeskOn(flag = process.env.WORD_DESK): boolean {
  return flag === "on";
}

/** The sentence Settings › System says about the switch. */
export function wordDeskLine(on = wordDeskOn()): string {
  return on
    ? "Writers can take sections out to Word from the Document and bring the file back there (WORD_DESK=on)."
    : "Taking sections out to Word from the Document is off on this site. It comes on with WORD_DESK=on.";
}

export type WordScope = { kind: "mine" } | { kind: "section"; section: string } | { kind: "all" };

/** A section's key: its heading's row, or "opening" for questions before any heading (as the Document anchors it). */
export const sectionKey = (s: Pick<DocumentSection, "requirement_id">) => s.requirement_id ?? "opening";

/** The questions a scope takes out, in document order. "Mine" is whole sections: the unit a writer hands off. Pure. */
export function scopeIds(sections: readonly DocumentSection[], scope: WordScope): string[] {
  const picked = sections.filter((s) => (scope.kind === "all" ? true : scope.kind === "mine" ? s.mine : sectionKey(s) === scope.section));
  return picked.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "answer" ? [b.requirement_id] : [])));
}

const TONE_WORD: Record<DocumentNote["tone"], string> = {
  blocked: "Can't be claimed",
  contradicts: "Contradicts the registry",
  unbacked: "No source backs this",
};

/** The margin notes on each answer as Word comments: what the words say that the app can't stand behind. Pure. */
export function wordNotes(sections: readonly DocumentSection[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const s of sections)
    for (const b of s.blocks) {
      if (b.kind !== "answer" || !b.item?.notes.length) continue;
      out.set(
        b.requirement_id,
        b.item.notes.map((n) => `${TONE_WORD[n.tone]}: “${n.phrase}”. ${n.detail}`),
      );
    }
  return out;
}

export const OUT_DAYS = 7;

export interface OutWith {
  actor_id: string;
  name: string;
  /** When the file went out. */
  at: string;
}

/**
 * Which answers are out in Word, and with whom: the latest download that marked them, until that
 * person uploads a file back to the RFP or OUT_DAYS pass. A later download by someone else moves
 * the marker to them.
 */
export function outWith(db: Db, rfp_id: string, now = new Date()): Map<string, OutWith> {
  const events = db
    .select({ type: workflow_events.event_type, actor_id: workflow_events.actor_id, at: workflow_events.event_at, metadata: workflow_events.metadata })
    .from(workflow_events)
    .where(and(eq(workflow_events.rfp_id, rfp_id), inArray(workflow_events.event_type, ["export.word_downloaded", "document_import.uploaded"])))
    .orderBy(asc(workflow_events.sequence))
    .all();
  const out = new Map<string, OutWith>();
  for (const e of events) {
    if (e.type === "document_import.uploaded") {
      for (const [id, o] of out) if (o.actor_id === e.actor_id) out.delete(id);
      continue;
    }
    if (e.metadata.out !== true || !Array.isArray(e.metadata.requirement_ids)) continue;
    const mark = { actor_id: e.actor_id, name: actorName(e.actor_id), at: e.at };
    for (const id of e.metadata.requirement_ids) if (typeof id === "string") out.set(id, mark);
  }
  const lapse = now.getTime() - OUT_DAYS * 86_400_000;
  for (const [id, o] of out) if (new Date(o.at).getTime() < lapse) out.delete(id);
  return out;
}

/** Each section's marker: who has any of its answers out, the earliest still out. Pure. */
export function sectionsOut(sections: readonly DocumentSection[], out: ReadonlyMap<string, OutWith>): Record<string, OutWith> {
  const by: Record<string, OutWith> = {};
  for (const s of sections)
    for (const b of s.blocks) {
      const o = b.kind === "answer" ? out.get(b.requirement_id) : undefined;
      const key = sectionKey(s);
      if (o && (!by[key] || o.at < by[key].at)) by[key] = o;
    }
  return by;
}
