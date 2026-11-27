"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { UNDO_TOAST_MS } from "@/components/shell/undo";
import { Textarea } from "@/components/ui/textarea";
import { changedSince, FIELD_NOT_SAVED, FIELD_SAVING, FieldBox, type SaveField } from "@/lib/write/field-box";

type Said = { ok: boolean; message: string };

/** One of the row's other cells, as the Draft page shows it; built on the server from the answer's version. */
export interface AnswerFieldView {
  cell: string;
  /** The buyer's header, in the buyer's words. */
  label: string;
  value: string;
  /** "Neil Brooks changed this, Nov 24", or null when nobody has. */
  changed: string | null;
  /** Who changed it last, for Undo's refusal: "you" for the person looking, or their name; null when nobody has. */
  changedBy: string | null;
}

/** The quiet control that takes a field off its row: words that say what it means, not a symbol. */
export const TAKE_OFF = "Not ours to fill";

/**
 * A buyer's header over a cell to fill, the answer's and each field's alike, so the answer and its fields read as one
 * set: the buyer's words as written, at the table size.
 */
export const SLOT_HEADER = "text-table text-pretty [overflow-wrap:anywhere]";

// The words stay quiet; on touch the press area is 44 px tall, and the header row grows to hold it.
const OFF = "ml-auto inline-flex shrink-0 items-center rounded-xs text-meta text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:focus-ring pointer-coarse:min-h-11";
const LINE = "text-meta text-muted-foreground";
const RETRY = "rounded-xs text-meta text-attention underline underline-offset-2 outline-none hover:text-foreground focus-visible:focus-ring pointer-coarse:min-h-11";

/**
 * D-563. Under the answer, one box per cell the buyer's row also asks for, each under the buyer's header. A box saves
 * when the person leaves it, and only when its words changed, as the answer's next version, with an Undo that puts the
 * words from before back. A header like "Notes" cannot be read either way, so every box is shown as found, and Not ours
 * to fill takes one off the row, with an Undo; nothing is written to that cell then.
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
  // The version a save goes on: the newest the page or a save has seen. The server sets the value on the newest version
  // whatever this says, so the last write wins; it is kept current so the card's words name the right version.
  const newest = useRef(version);
  const shown = useRef(version);
  useEffect(() => {
    if (version > newest.current || version < shown.current) newest.current = version;
    shown.current = version;
  }, [version]);
  // Saves go one after another, so each reads the version the one before it wrote.
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const saver =
    (cell: string, box: () => FieldBox, field: () => AnswerFieldView): SaveField =>
    (value, before, o) => {
      const done = queue.current.then(async (): Promise<number | null> => {
        const r = await set(rfpId, requirementId, newest.current, cell, value).catch((): Said => ({ ok: false, message: "That did not save. Check the connection and try again." }));
        if (!r.ok) {
          toast.error(r.message);
          return null;
        }
        const written = "version" in r && r.version ? r.version : newest.current;
        newest.current = written;
        if (!o.undo)
          toast(r.message, {
            duration: UNDO_TOAST_MS,
            action: {
              label: "Undo",
              onClick: () => {
                const undone = box().undo(value, before);
                // Not a dead end: one line says who changed it, and that their words stay.
                if (!undone.ok) toast(changedSince(field().label, undone.by === "you" ? "you" : (field().changedBy ?? "someone else")), { duration: UNDO_TOAST_MS });
              },
            },
          });
        router.refresh();
        return written;
      });
      queue.current = done;
      return done;
    };

  const off = (cell: string) => {
    void takeOff(rfpId, requirementId, cell)
      .catch((): Said => ({ ok: false, message: "That did not save. Check the connection and try again." }))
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
                duration: UNDO_TOAST_MS,
                action: {
                  label: "Undo",
                  onClick: () =>
                    void putBack(rfpId, batch)
                      .catch((): Said => ({ ok: false, message: "That did not save. Check the connection and try again." }))
                      .then((b) => (b.ok ? router.refresh() : toast.error(b.message))),
                },
              }
            : { duration: UNDO_TOAST_MS },
        );
        router.refresh();
      });
  };

  return (
    <div className="flex flex-col gap-4">
      {fields.map((f) => (
        <FieldRow key={f.cell} field={f} version={version} canWrite={canWrite} saver={(box, field) => saver(f.cell, box, field)} off={off} />
      ))}
    </div>
  );
}

function FieldRow({
  field,
  version,
  canWrite,
  saver,
  off,
}: {
  field: AnswerFieldView;
  version: number;
  canWrite: boolean;
  saver: (box: () => FieldBox, field: () => AnswerFieldView) => SaveField;
  off: (cell: string) => void;
}) {
  const id = useId();
  const [box] = useState(() => new FieldBox(field.value));
  // The page's save closes over the newest props; the box, made once, calls whichever is current.
  // The newest props, for an Undo pressed after a refresh.
  const shown = useRef(field);
  useEffect(() => {
    shown.current = field;
    box.connect(saver(() => box, () => shown.current));
  });
  const s = useSyncExternalStore(box.subscribe, box.get, box.get);

  // A value saved elsewhere (another writer, Ask's card, Undo) and the version a save wrote arrive with the refresh.
  useEffect(() => box.arrived(field.value, version), [box, field.value, version]);

  // Leaving the page (a link, Back, Next question) takes the box away: it saves what was typed first. A reload or a
  // closed tab asks the browser to keep the page while words are not saved.
  useEffect(() => {
    const unload = (e: BeforeUnloadEvent) => {
      if (box.unsaved) e.preventDefault();
    };
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("beforeunload", unload);
      void box.leave();
    };
  }, [box]);

  if (!canWrite)
    return (
      <div className="flex flex-col gap-1">
        <p className={SLOT_HEADER}>{field.label}</p>
        <p className="text-table whitespace-pre-wrap text-pretty [overflow-wrap:anywhere]">{field.value || <span className="text-muted-foreground">Nothing in this cell yet</span>}</p>
        {field.changed && <p className={LINE}>{field.changed}</p>}
      </div>
    );

  return (
    <div className="flex flex-col gap-1.5">
      {/* "Not ours to fill" keeps one place: the right end of the header's line, or a line of its own when the header fills it. */}
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <label htmlFor={id} className={`min-w-0 ${SLOT_HEADER}`}>
          {field.label}
        </label>
        <button type="button" className={OFF} onClick={() => off(field.cell)}>
          {TAKE_OFF}
        </button>
      </div>
      <Textarea
        id={id}
        value={s.text}
        rows={1}
        maxLength={32000}
        className="min-h-9"
        onChange={(e) => box.type(e.target.value)}
        onKeyDown={(e) => {
          if (box.key({ key: e.key, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing })) e.preventDefault();
        }}
        onBlur={() => void box.leave()}
      />
      <p className={LINE} aria-live="polite">
        {s.status === "saving" ? (
          FIELD_SAVING
        ) : s.status === "failed" ? (
          <button type="button" className={RETRY} onClick={() => void box.retry()}>
            {FIELD_NOT_SAVED}
          </button>
        ) : (
          field.changed
        )}
      </p>
    </div>
  );
}
