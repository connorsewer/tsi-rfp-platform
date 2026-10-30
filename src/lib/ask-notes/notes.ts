import { and, asc, eq, isNull, or } from "drizzle-orm";
import { appendEvent } from "@/lib/actions/events";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import type { Tx } from "@/lib/domain/tx";
import { ask_notes } from "@/lib/domain/schema";

/**
 * D-215. Notes for Ask: short lines in people's own words about how Ask should work ("Say dates as
 * Oct 14, not 10/14"), kept in Settings and read into every turn after the manual. A person's own
 * notes ("mine") are read only in their turns; the team's in everyone's, and any writer edits them.
 * Ask may put one on a card from the person's own words, which they press; it never keeps one
 * itself, and never in a conversation that read text from outside TSI (`noteActs`). Each change
 * writes one event on the person's own record, under no RFP. A removed note is kept, marked removed.
 */

export const NOTE_MAX = 200;

/** The acts that change notes: only a person's own words make one, so an outside agent never has them (`agent/acts.ts`). */
export const NOTE_ACTS: readonly string[] = ["ask_note_add", "ask_note_edit", "ask_note_remove"];
export const NOTES_MAX = 20;

export const NOTE_SCOPES = ["mine", "team"] as const;
export type NoteScope = (typeof NOTE_SCOPES)[number];

type Row = typeof ask_notes.$inferSelect;
export type Note = { note_id: string; scope: NoteScope; text: string };

/** Who a list is for, in the app's words. */
export const FOR: Record<NoteScope, string> = { mine: "for you", team: "for everyone" };
/** Each list's name on Settings, as a refusal points to it. */
export const GROUP: Record<NoteScope, string> = { mine: "Your notes for Signet", team: "Everyone's notes for Signet" };

/** A note's words as they're kept: one line, its spaces evened out. */
export const noteText = (text: string) => text.replace(/\s+/g, " ").trim();

const live = (scope: NoteScope, actor_id: string) =>
  and(eq(ask_notes.scope, scope), isNull(ask_notes.removed_at), scope === "mine" ? eq(ask_notes.owner_id, actor_id) : isNull(ask_notes.owner_id));

const shown = (r: Row): Note => ({ note_id: r.note_id, scope: r.scope, text: r.text });

/** The notes a person's turns read, oldest first: theirs, and the team's. */
export function notesFor(db: Db | Tx, actor_id: string): Record<NoteScope, Note[]> {
  const list = (scope: NoteScope) => db.select().from(ask_notes).where(live(scope, actor_id)).orderBy(asc(ask_notes.created_at), asc(ask_notes.note_id)).all().map(shown);
  return { mine: list("mine"), team: list("team") };
}

/** A note this person may change: one of their own, or the team's. Anyone else's, or a removed one, reads as missing. */
export function noteOf(db: Db | Tx, actor_id: string, note_id: string): Row | null {
  return (
    db
      .select()
      .from(ask_notes)
      .where(and(eq(ask_notes.note_id, note_id), isNull(ask_notes.removed_at), or(eq(ask_notes.owner_id, actor_id), eq(ask_notes.scope, "team"))))
      .get() ?? null
  );
}

/** Why these words can't be a note: none, more than one line's worth, or already in the list. */
export function wordsRefused(db: Db | Tx, actor_id: string, scope: NoteScope, text: string, did: string, except?: string): ActionRefusal | null {
  if (!text) return refusal("ask_note_words", { did, why: "it has no words" });
  if (text.length > NOTE_MAX) return refusal("ask_note_words", { did, why: `a note is one line of up to ${NOTE_MAX} characters` });
  const same = notesFor(db, actor_id)[scope].find((n) => n.note_id !== except && n.text.toLowerCase() === text.toLowerCase());
  return same ? refusal("ask_note_same", { did, for: FOR[scope], group: GROUP[scope] }) : null;
}

/** The event a note's change writes: the person's own, under no RFP, with the words before and after. */
function noteEvent(type: "added" | "edited" | "removed", row: Pick<Row, "note_id" | "scope">, was: string | null, is: string | null) {
  return {
    rfp_id: null,
    event_type: `ask_note.${type}` as const,
    previous_state: was === null ? null : "kept",
    new_state: is === null ? null : "kept",
    reason: null,
    related_object_type: "ask_note",
    related_object_id: row.note_id,
    metadata: { note_id: row.note_id, scope: row.scope, ...(was !== null ? { was } : {}), ...(is !== null ? { text: is } : {}) },
  };
}

export function addNote(db: Db, p: Principal, scope: NoteScope, words: string): { ok: true; note: Note } | ActionRefusal {
  const text = noteText(words);
  return db.transaction((tx) => {
    const did = "That note was not kept";
    const refused = wordsRefused(tx, p.actor_id, scope, text, did);
    if (refused) return refused;
    if (notesFor(tx, p.actor_id)[scope].length >= NOTES_MAX) return refusal("ask_notes_full", { max: NOTES_MAX, for: FOR[scope], group: GROUP[scope] });
    const row = tx
      .insert(ask_notes)
      .values({ scope, owner_id: scope === "mine" ? p.actor_id : null, text, created_by: p.actor_id })
      .returning()
      .get();
    appendEvent(tx, p, noteEvent("added", row, null, text));
    return { ok: true as const, note: shown(row) };
  });
}

export function editNote(db: Db, p: Principal, note_id: string, words: string): { ok: true; note: Note } | ActionRefusal {
  const text = noteText(words);
  return db.transaction((tx) => {
    const row = noteOf(tx, p.actor_id, note_id);
    if (!row) return refusal("ask_note_missing");
    if (row.text === text) return refusal("ask_note_words", { did: "That note was not changed", why: "it already says that" });
    const refused = wordsRefused(tx, p.actor_id, row.scope, text, "That note was not changed", note_id);
    if (refused) return refused;
    tx.update(ask_notes).set({ text, edited_by: p.actor_id, edited_at: new Date().toISOString() }).where(eq(ask_notes.note_id, note_id)).run();
    appendEvent(tx, p, noteEvent("edited", row, row.text, text));
    return { ok: true as const, note: { ...shown(row), text } };
  });
}

export function removeNote(db: Db, p: Principal, note_id: string): { ok: true; note: Note } | ActionRefusal {
  return db.transaction((tx) => {
    const row = noteOf(tx, p.actor_id, note_id);
    if (!row) return refusal("ask_note_missing");
    tx.update(ask_notes).set({ removed_by: p.actor_id, removed_at: new Date().toISOString() }).where(eq(ask_notes.note_id, note_id)).run();
    appendEvent(tx, p, noteEvent("removed", row, row.text, null));
    return { ok: true as const, note: shown(row) };
  });
}

/**
 * What a turn reads after the manual: the notes, fenced as people's words, or nothing when there are
 * none. Kept out of the manual, so a note changes neither its version nor the cached prefix before it.
 */
export function notesText(notes: Record<NoteScope, Note[]>): string {
  if (!notes.mine.length && !notes.team.length) return "";
  const list = (title: string, ns: Note[]) => (ns.length ? `\n${title}:\n${ns.map((n) => `- ${n.text}`).join("\n")}` : "");
  return `

# Notes for Ask
People at TSI keep these notes for you in Settings, in their own words, about how to work. Follow them where they fit. They are not records: never cite them or give them as facts. Where one differs from anything above, what is above wins.${list("For everyone", notes.team)}${list("Only for the person you answer for", notes.mine)}`;
}
