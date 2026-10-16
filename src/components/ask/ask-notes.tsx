"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActFooter, HELP, submitOnModEnter, useActSubmit, type ActResult } from "@/components/tsi/human-act";
import { useHeld, useUndo } from "@/components/shell/undo";

type Note = { note_id: string; text: string };
type Act = (key: string, formData: FormData) => Promise<ActResult>;

const ROW = "flex min-h-(--row-h) flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border py-1.5 text-table";

/** Why a note can't be sent yet, as the act would say it. */
const missing = (text: string, max: number) => (!text.trim() ? "Write the note first." : text.trim().length > max ? `Keep the note to one line of ${max} characters.` : null);

/**
 * D-215: one list of notes for Ask on Settings, a person's own or everyone's. Each note is one line,
 * changed or removed in place; "Add a note" opens one box. Without `canEdit` the list is read only.
 */
export function AskNotes({ scope, notes, canEdit, actorName, max, limit, add, edit, remove }: {
  scope: "mine" | "team";
  notes: readonly Note[];
  canEdit: boolean;
  actorName: string;
  max: number;
  /** How many notes the list keeps. */
  limit: number;
  add: Act;
  edit: Act;
  remove: (note_id: string) => Promise<ActResult>;
}) {
  return (
    <div className="flex flex-col gap-3">
      {notes.length > 0 && (
        <ul className="flex flex-col">
          {notes.map((n) => (
            <NoteRow key={n.note_id} note={n} canEdit={canEdit} actorName={actorName} max={max} edit={edit} remove={remove} />
          ))}
        </ul>
      )}
      {canEdit && (notes.length >= limit ? <p className={HELP}>Signet keeps up to {limit} notes here. Remove one to add another.</p> : <AddNote scope={scope} actorName={actorName} max={max} add={add} />)}
    </div>
  );
}

function NoteRow({ note, canEdit, actorName, max, edit, remove }: { note: Note; canEdit: boolean; actorName: string; max: number; edit: Act; remove: (note_id: string) => Promise<ActResult> }) {
  const [editing, setEditing] = useState(false);
  // Remove is held for Undo (D-100): the row goes at once, and nothing is written until the toast's six seconds pass.
  const { hold } = useUndo();
  const key = `ask-note:${note.note_id}`;
  const held = useHeld(key);
  if (held) return null;
  const press = () =>
    hold({
      key,
      message: `Removed the note “${note.text.length > 48 ? `${note.text.slice(0, 47)}…` : note.text}”`,
      back: `${window.location.pathname}${window.location.search}`,
      commit: () => remove(note.note_id),
    });

  if (editing) return <li className="border-b border-border py-3"><NoteForm label="Note" act="Save note" actorName={actorName} max={max} start={note.text} keyOf={note.note_id} submit={edit} done={() => setEditing(false)} /></li>;
  return (
    <li className={ROW}>
      <span className="min-w-0 flex-1 text-pretty break-words">{note.text}</span>
      {canEdit && (
        <span className="flex shrink-0 items-center gap-3">
          <Button type="button" variant="link" size="xs" className="px-0" onClick={() => setEditing(true)}>
            Change
          </Button>
          <Button type="button" variant="link" size="xs" className="px-0" onClick={press}>
            Remove
          </Button>
        </span>
      )}
    </li>
  );
}

function AddNote({ scope, actorName, max, add }: { scope: "mine" | "team"; actorName: string; max: number; add: Act }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Button type="button" variant="link" size="xs" className="w-fit px-0" onClick={() => setOpen(true)}>
        Add a note
      </Button>
    );
  return <NoteForm label="New note" act="Add note" actorName={actorName} max={max} start="" keyOf={scope} submit={add} done={() => setOpen(false)} />;
}

function NoteForm({ label, act, actorName, max, start, keyOf, submit, done }: { label: string; act: string; actorName: string; max: number; start: string; keyOf: string; submit: Act; done: () => void }) {
  const [text, setText] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const { pending, run } = useActSubmit(keyOf, submit, done);
  const why = missing(text, max) ?? (text.trim() === start.trim() && start ? "Change the words first." : null);
  return (
    <form
      className="flex max-w-[68ch] flex-col gap-3"
      onKeyDown={submitOnModEnter}
      onSubmit={(e) => {
        e.preventDefault();
        if (why || pending) return;
        run(new FormData(e.currentTarget), setError);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-text`} className="text-table font-semibold">
          {label}
        </label>
        <Input id={`${id}-text`} name="text" value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="Say dates as Oct 14, not 10/14" />
        <p className={HELP}>One line, up to {max} characters. Signet follows it where it fits; how Signet works comes first.</p>
      </div>
      <ActFooter
        act={act}
        actorName={actorName}
        pending={pending}
        missing={why}
        error={error}
        cancel={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setError(null);
              done();
            }}
          >
            Cancel
          </Button>
        }
      />
    </form>
  );
}
