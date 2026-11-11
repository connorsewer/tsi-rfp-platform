import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import type { Db } from "@/lib/domain/db";
import { addNote, editNote, FOR, GROUP, NOTE_MAX, NOTE_SCOPES, NOTES_MAX, noteOf, notesFor, noteText, removeNote, wordsRefused, type NoteScope } from "./notes";

/**
 * D-215: notes for Ask, kept, changed and taken off, defined once. Settings' own lists reach these
 * through `serverAction`; Ask puts each on a card its person presses, with words it may change there
 * (no reverse, so Ask never keeps a note itself). A note comes only from the person's own words. In a
 * conversation that read text from outside TSI, a note for everyone refuses, at the card and at the
 * press, so a planted "remember that…" can't reach anyone else's conversations; the person's own note
 * still goes on a card, which shows its words and what the conversation read (D-223).
 */
type Said = { ok: boolean; message: string };
type Preview = ActionPreview | ActionRefusal;

const settings = () => ["/settings"];
const ID = z.string().min(1).max(200);
// Longer words than a note keeps reach the act, which says why in the app's words.
const TEXT = z.string().max(NOTE_MAX * 4);

/** Everyone's notes change only from a person's own words: never in a conversation that read outside text (D-223). */
const outside = (p: Principal, scope: NoteScope, did: string) => (p.marked && scope === "team" ? refusal("ask_note_outside", { did }) : null);
const KEPT = "That note was not kept";
const CHANGED = "That note was not changed";
const REMOVED = "That note was not removed";

/** The version a card read: the list's notes as they stand, so a note added or changed meanwhile stales it. */
const listVersion = (db: Db, actor_id: string, scope: NoteScope) => ({ [`ask_notes:${scope === "mine" ? actor_id : "team"}`]: digest(notesFor(db, actor_id)[scope]) });

const quoted = (text: string) => `“${text}”`;

export const NOTE_ACTIONS = {
  ask_note_add: defineAction({
    name: "ask_note_add",
    title: "Add a note for Signet",
    describe: "Keeps a note, one line in the person's own words, read at the start of every later conversation: theirs alone, or everyone's.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "ask_note_remove" },
    lasting: "The note is read in every conversation until someone removes it in Settings.",
    input: z.object({
      scope: z.enum(NOTE_SCOPES).describe("mine: read only in this person's conversations. team: read in everyone's, only when the person says it is for the team."),
      text: TEXT.describe(`The note, in the person's own words from their message, as one line of up to ${NOTE_MAX} characters.`),
    }),
    editable: ["text"],
    refresh: settings,
    preview: (i, { db, principal }): Preview => {
      const refused = outside(principal, i.scope, KEPT) ?? wordsRefused(db, principal.actor_id, i.scope, noteText(i.text), KEPT);
      if (refused) return refused;
      if (notesFor(db, principal.actor_id)[i.scope].length >= NOTES_MAX) return refusal("ask_notes_full", { max: NOTES_MAX, for: FOR[i.scope], group: GROUP[i.scope] });
      return { says: `Add a note for Signet, ${FOR[i.scope]}: ${quoted(noteText(i.text))}`, shows: { scope: i.scope, text: noteText(i.text) }, versions: listVersion(db, principal.actor_id, i.scope) };
    },
    run: (i, { db, principal }): Said | ActionRefusal => {
      const refused = outside(principal, i.scope, KEPT);
      if (refused) return refused;
      const kept = addNote(db, principal, i.scope, i.text);
      return isActionRefusal(kept) ? kept : { ok: true, message: `Signet will read the note in ${i.scope === "mine" ? "your" : "everyone's"} conversations.` };
    },
  }),

  ask_note_edit: defineAction({
    name: "ask_note_edit",
    title: "Change a note for Signet",
    describe: "Changes the words of a note read in conversations, the person's own or the team's, by its id on /settings.",
    class: "do",
    who: "writer",
    undo: "none",
    lasting: "The new words are read from the next conversation on.",
    input: z.object({
      note_id: ID.describe("The note's id, from /settings."),
      text: TEXT.describe(`The new words, in the person's own words from their message, as one line of up to ${NOTE_MAX} characters.`),
    }),
    editable: ["text"],
    refresh: settings,
    preview: (i, { db, principal }): Preview => {
      const row = noteOf(db, principal.actor_id, i.note_id);
      if (!row) return refusal("ask_note_missing");
      const refused = outside(principal, row.scope, CHANGED);
      if (refused) return refused;
      const text = noteText(i.text);
      if (row.text === text) return refusal("ask_note_words", { did: "That note was not changed", why: "it already says that" });
      const words = wordsRefused(db, principal.actor_id, row.scope, text, "That note was not changed", row.note_id);
      if (words) return words;
      return { says: `Change a note for Signet, ${FOR[row.scope]}, to ${quoted(text)}`, shows: { scope: row.scope, was: row.text, text }, versions: { [`ask_notes:${row.note_id}`]: digest(row.text) } };
    },
    run: (i, { db, principal }): Said | ActionRefusal => {
      // A note that isn't there is the list's own refusal, as on the card.
      const row = noteOf(db, principal.actor_id, i.note_id);
      const refused = row && outside(principal, row.scope, CHANGED);
      if (refused) return refused;
      const changed = editNote(db, principal, i.note_id, i.text);
      return isActionRefusal(changed) ? changed : { ok: true, message: "Signet will read the new words from your next conversation on." };
    },
  }),

  ask_note_remove: defineAction({
    name: "ask_note_remove",
    title: "Remove a note for Signet",
    describe: "Takes a note read in conversations, the person's own or the team's, off its list, by its id on /settings.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "ask_note_add" },
    lasting: "The note is no longer read; to have it again, add it again in Settings.",
    input: z.object({ note_id: ID.describe("The note's id, from /settings.") }),
    refresh: settings,
    preview: (i, { db, principal }): Preview => {
      const row = noteOf(db, principal.actor_id, i.note_id);
      if (!row) return refusal("ask_note_missing");
      const refused = outside(principal, row.scope, REMOVED);
      if (refused) return refused;
      return { says: `Remove a note for Signet, ${FOR[row.scope]}: ${quoted(row.text)}`, shows: { scope: row.scope, text: row.text }, versions: { [`ask_notes:${row.note_id}`]: digest(row.text) } };
    },
    run: (i, { db, principal }): Said | ActionRefusal => {
      // A note that isn't there is the list's own refusal, as on the card.
      const row = noteOf(db, principal.actor_id, i.note_id);
      const refused = row && outside(principal, row.scope, REMOVED);
      if (refused) return refused;
      const gone = removeNote(db, principal, i.note_id);
      return isActionRefusal(gone) ? gone : { ok: true, message: "Signet will not read that note again." };
    },
  }),
};
