"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { HIT_Y } from "@/components/ui/hit-area";
import { Textarea } from "@/components/ui/textarea";

type Said = { ok: boolean; message: string };

/** What a save needs from its box: the value saved last, a way to put a value back in it, and what to do when the save fails. */
type Box = { saved: () => string; back: (v: string) => void; failed: () => void };

/** One of the row's other cells, as the Draft page shows it; built on the server from the answer's version. */
export interface AnswerFieldView {
  cell: string;
  /** The buyer's header, in the buyer's words. */
  label: string;
  value: string;
  /** "Neil Brooks changed this, Nov 24", or null when nobody has. */
  changed: string | null;
}

/** The quiet control that takes a field off its row: words that say what it means, not a symbol. */
export const TAKE_OFF = "Not ours to fill";

const OFF = `${HIT_Y} shrink-0 rounded-xs text-meta text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:focus-ring`;

/**
 * D-563. Under the answer, one box per cell the buyer's row also asks for, each under the buyer's header. A box saves
 * when the person leaves it, as the answer's next version, with an Undo that puts the value from before back. A header
 * like "Notes" cannot be read either way, so every box is shown as found, and Not ours to fill takes one off the row,
 * with an Undo; nothing is written to that cell then.
 */
export function AnswerFields({
  rfpId,
  requirementId,
  version,
  fields,
  canWrite,
  set,
  takeOff,
  putBack,
}: {
  rfpId: string;
  requirementId: string;
  /** The newest version: a value is set on it, as the next version. */
  version: number;
  fields: AnswerFieldView[];
  /** A writer on the newest version; anyone else reads the values. */
  canWrite: boolean;
  set: (rfp_id: string, requirement_id: string, version: number, cell: string, value: string) => Promise<Said & { version?: number }>;
  takeOff: (rfp_id: string, requirement_id: string, cell: string) => Promise<Said & { batch?: string }>;
  putBack: (rfp_id: string, batch: string) => Promise<Said>;
}) {
  const router = useRouter();
  // The version a save goes on: the newest the page or a save has seen, so two boxes left one after the other both land.
  // When the page's newest goes down (a redraft undone deletes a version), the page is right and the save's number is gone.
  const newest = useRef(version);
  const shown = useRef(version);
  useEffect(() => {
    if (version > newest.current || version < shown.current) newest.current = version;
    shown.current = version;
  }, [version]);
  // Saves go one after another, so each reads the version the one before it wrote.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const save = (cell: string, value: string, before: string, box: Box, said = true) => {
    queue.current = queue.current.then(async () => {
      const r = await set(rfpId, requirementId, newest.current, cell, value).catch((): Said => ({ ok: false, message: "That did not save. Reload the page and try again." }));
      if (!r.ok) {
        box.failed();
        toast.error(r.message);
        return;
      }
      if ("version" in r && r.version) newest.current = r.version;
      if (said)
        toast(r.message, {
          action: {
            label: "Undo",
            onClick: () => {
              // A value typed or set since this save stays: Undo takes back this save only.
              if (box.saved() !== value) {
                toast.error("That cell has changed since, so Undo left it as it is.");
                return;
              }
              box.back(before);
              save(cell, before, value, { ...box, failed: () => box.back(value) }, false);
            },
          },
        });
      router.refresh();
    });
  };

  const off = (cell: string) => {
    void takeOff(rfpId, requirementId, cell)
      .catch((): Said => ({ ok: false, message: "That did not save. Reload the page and try again." }))
      .then((r) => {
        if (!r.ok) {
          toast.error(r.message);
          return;
        }
        const batch = "batch" in r ? r.batch : undefined;
        toast(
          r.message,
          batch
            ? {
                action: {
                  label: "Undo",
                  onClick: () =>
                    void putBack(rfpId, batch)
                      .catch((): Said => ({ ok: false, message: "That did not save. Reload the page and try again." }))
                      .then((b) => (b.ok ? router.refresh() : toast.error(b.message))),
                },
              }
            : undefined,
        );
        router.refresh();
      });
  };

  return (
    <div className="flex flex-col gap-4">
      {fields.map((f) => (
        <FieldBox key={f.cell} field={f} canWrite={canWrite} save={save} off={off} />
      ))}
    </div>
  );
}

function FieldBox({
  field,
  canWrite,
  save,
  off,
}: {
  field: AnswerFieldView;
  canWrite: boolean;
  save: (cell: string, value: string, before: string, box: Box) => void;
  off: (cell: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState(field.value);
  // The value saved last, so leaving the box unchanged saves nothing.
  const saved = useRef(field.value);
  // A value saved elsewhere (another writer, Ask's card, Undo) arrives with the refresh; it replaces the box unless the person is typing in it.
  const [seen, setSeen] = useState(field.value);
  if (seen !== field.value) {
    setSeen(field.value);
    if (text === seen) setText(field.value);
  }
  useEffect(() => {
    saved.current = field.value;
  }, [field.value]);

  if (!canWrite)
    return (
      <div className="flex flex-col gap-1">
        <p className="text-table text-pretty [overflow-wrap:anywhere]">{field.label}</p>
        <p className="text-table whitespace-pre-wrap text-pretty [overflow-wrap:anywhere]">{field.value || <span className="text-muted-foreground">Nothing in this cell yet</span>}</p>
        {field.changed && <p className="text-meta text-muted-foreground">{field.changed}</p>}
      </div>
    );

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <label htmlFor={id} className="min-w-0 text-table text-pretty [overflow-wrap:anywhere]">
          {field.label}
        </label>
        <button type="button" className={OFF} onClick={() => off(field.cell)}>
          {TAKE_OFF}
        </button>
      </div>
      <Textarea
        id={id}
        value={text}
        rows={1}
        maxLength={32000}
        className="min-h-9"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const value = text.trim();
          const before = saved.current;
          if (value === before) return;
          saved.current = value;
          save(field.cell, value, before, {
            saved: () => saved.current,
            back: (v) => {
              saved.current = v;
              setText(v);
            },
            // The words stay in the box, so leaving it again tries again.
            failed: () => (saved.current = before),
          });
        }}
      />
      {field.changed && <p className="text-meta text-muted-foreground">{field.changed}</p>}
    </div>
  );
}
