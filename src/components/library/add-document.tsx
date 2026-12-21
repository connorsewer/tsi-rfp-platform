"use client";

import { FilePlus2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { undoDocumentBatchAction } from "@/app/content/actions";
import { useUndo } from "@/components/shell/undo";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { UPLOAD_MAX_MB, UPLOAD_TYPES } from "@/lib/library/upload-types";
import { FILES_PER_PRESS, limitSaid, personal, pressLabel, pressMissing, pressSaid, repeats, rowFor, stoppedSaid, toAdd, type UploadRow } from "@/lib/library/upload-rows";
import type { DocType } from "@/lib/retrieve/import/document-classify";
import { cn } from "@/lib/utils";
import { DocumentFields, DocumentRow, mb } from "./add-document-row";

type Add = (fd: FormData) => Promise<{ ok: boolean; message: string; id?: string; duplicate?: boolean }>;

const newKey = () => crypto.randomUUID();

/** The file's sha-256 in hex, or null where the browser cannot read it (a plain-http page). */
async function shaOf(file: File): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  try {
    const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * D-097. Add a document to the library: pick a file, check what its name says it is, add it.
 * The dialog reads the name the same way the folder import does (document-classify.ts), so the
 * fields arrive filled and a person only corrects what's wrong. With `replaces`, the new copy
 * retires the one open on the page. With `person`, it adds a resume or bio for that person.
 *
 * D-639: from the Library, several files: one row and one `add` call each, so a failure never stops the rest.
 * Closing while it adds stops the files not started yet; what was added keeps its Undo.
 */
export function AddDocument({
  add,
  replaces,
  person,
  trigger = "button",
  onAdded,
  open: openProp,
  onOpenChange,
}: {
  add: Add;
  replaces?: { id: string; title: string; doc_type: DocType; entity: "TSI" | "TSI Canada" };
  person?: string;
  /** "none": no button of its own; a menu opens it through `open` and `onOpenChange`. */
  trigger?: "button" | "quiet" | "none";
  onAdded?: (id: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const router = useRouter();
  const { offer } = useUndo();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const setOpen = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwnOpen(next));
  const [rows, setRows] = useState<UploadRow[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();
  const [run, setRun] = useState({ step: 0, of: 0 });
  const stop = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { file: useId(), hint: useId() };
  const several = !replaces && !person;

  const pick = (list: FileList | null | undefined) => {
    setError(null);
    setNote(null);
    const files = [...(list ?? [])];
    if (!files.length) return;
    const room = several ? FILES_PER_PRESS - rows.length : 1;
    const taken = files.slice(0, Math.max(0, room));
    if (files.length > taken.length) setNote(several ? limitSaid(taken.length, files.length - taken.length) : null);
    const made = taken.map((f) => rowFor(f, newKey(), { person, replaces }));
    if (!several && made[0]?.refused) return setError(made[0].said);
    setRows((now) => (several ? [...now, ...made] : made));
    if (input.current) input.current.value = "";
    if (several)
      for (const row of made)
        if (!row.refused) void shaOf(row.file).then((sha) => setRows((now) => now.map((r) => (r.key === row.key ? { ...r, sha } : r))));
  };

  const reset = () => {
    setRows([]);
    setError(null);
    setNote(null);
    setTried(false);
    setRun({ step: 0, of: 0 });
    if (input.current) input.current.value = "";
  };

  const setRow =
    (key: string) =>
    <K extends keyof UploadRow>(k: K, v: UploadRow[K]) =>
      setRows((now) => now.map((r) => (r.key === key ? { ...r, [k]: v } : r)));
  const remove = (key: string) => setRows((now) => now.filter((r) => r.key !== key));

  const missing = pressMissing(rows);

  const send = async (row: UploadRow, batch: string | null) => {
    const fd = new FormData();
    fd.set("file", row.file);
    fd.set("title", row.title);
    fd.set("doc_type", row.doc_type);
    fd.set("entity", row.entity);
    fd.set("valid_through", row.valid_through);
    if (personal(row)) fd.set("person", row.person);
    if (replaces) fd.set("replaces", replaces.id);
    if (batch) fd.set("upload_batch", batch);
    try {
      return await add(fd);
    } catch {
      return { ok: false, message: "That file did not go up. Press again to try it again." } as Awaited<ReturnType<Add>>;
    }
  };

  const submit = () => {
    setTried(true);
    if (pending || missing) return;
    const go = toAdd(rows);
    if (!go.length) return;
    setError(null);
    const batch = several ? crypto.randomUUID() : null;
    stop.current = false;
    start(async () => {
      let added = 0;
      let toPeople = 0;
      let already = 0;
      let last: string | null = null;
      let lastSaid = "";
      let sent = 0;
      for (const row of go) {
        if (stop.current) break;
        setRun({ step: ++sent, of: go.length });
        setRows((now) => now.map((r) => (r.key === row.key ? { ...r, state: "adding", said: null } : r)));
        const r = await send(row, batch);
        const dup = r.ok && "duplicate" in r && !!r.duplicate;
        lastSaid = r.message;
        if (r.ok && r.id) {
          last = r.id;
          if (dup) already++;
          else {
            added++;
            if (personal(row)) toPeople++;
          }
        }
        setRows((now) => now.map((x) => (x.key === row.key ? { ...x, state: !r.ok || !r.id ? "failed" : dup ? "already" : "added", said: r.message, id: r.id ?? null } : x)));
      }
      router.refresh();
      const failed = sent - added - already;
      const undo = batch && added ? () => undoDocumentBatchAction({ batch_id: batch }) : null;
      if (stop.current) {
        // Closed while adding: the dialog is gone, so the line says what happened to the rest.
        const said = stoppedSaid(added, go.length);
        if (undo) offer({ message: said, undo });
        else toast(added ? said : "Nothing was added.");
        reset();
        return;
      }
      const said = pressSaid(added, already, failed + rows.filter((r) => r.refused).length, toPeople);

      if (rows.length === 1) {
        if (failed || !last) {
          setRows((now) => now.map((x) => ({ ...x, state: "ready", said: null })));
          return setError(lastSaid);
        }
        if (undo) offer({ message: said, undo });
        else toast(lastSaid);
        setOpen(false);
        reset();
        if (onAdded) onAdded(last);
        else router.push(`/content/${last}`);
        return;
      }
      if (!failed) {
        if (undo) offer({ message: said, undo });
        else toast(said);
        setOpen(false);
        reset();
        return;
      }
      if (undo) offer({ message: said, undo });
      setRun({ step: 0, of: 0 });
      setRows((now) => now.filter((r) => r.state !== "added" && r.state !== "already"));
      setError(failed === 1 ? "1 file was not added. Fix it and press again." : `${failed} files were not added. Fix them and press again.`);
      setTried(false);
    });
  };

  const title = replaces ? "Replace with a newer copy" : person ? `Add a resume or bio for ${person}` : rows.length === 1 ? "Add a document" : "Add documents";
  const one = rows.length === 1 ? rows[0] : null;
  const list = !!rows.length && !(one && one.state !== "failed" && one.state !== "already" && one.state !== "added");
  const same = repeats(rows);

  const zone = (small: boolean) => (
    <label
      htmlFor={ids.file}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        pick(e.dataTransfer.files);
      }}
      className={cn(
        "flex cursor-pointer flex-col items-center gap-1.5 rounded-md border border-dashed border-border-strong px-4 text-center text-table text-muted-foreground transition-colors hover:bg-surface-subtle has-focus-visible:focus-ring",
        small ? "py-3" : "py-8",
        dragging && "border-link bg-surface-subtle",
      )}
    >
      {!small && <Upload aria-hidden className="size-4 text-tertiary" />}
      <span>
        <span className="text-foreground underline underline-offset-2">{small ? "Add more files" : several ? "Choose files" : "Choose a file"}</span> or drop {several ? "them" : "it"} here
      </span>
      {!small && (
        <span id={ids.hint} className="text-meta text-tertiary">
          PDF, Word, Excel, PowerPoint, images or text, up to {UPLOAD_MAX_MB} MB{several ? ` each, ${FILES_PER_PRESS} at a time` : ""}
        </span>
      )}
      <input
        ref={input}
        id={ids.file}
        type="file"
        multiple={several}
        accept={UPLOAD_TYPES.join(",")}
        aria-describedby={small ? undefined : ids.hint}
        className="sr-only"
        onChange={(e) => pick(e.currentTarget.files)}
      />
    </label>
  );

  return (
    <>
      {trigger === "button" ? (
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          <FilePlus2 aria-hidden className="size-3.5" />
          <span className="@max-3xl:sr-only">{replaces ? "Replace file" : "Add document"}</span>
        </Button>
      ) : trigger === "none" ? null : (
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
          <FilePlus2 aria-hidden />
          {replaces ? "Replace file" : person ? "Add a file" : "Add document"}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          // Closing while it adds stops the rest; the press ends and resets the rows itself.
          if (pending && !next) stop.current = true;
          setOpen(next);
          if (!next && !pending) reset();
        }}
      >
        <DialogContent className="sm:max-w-lg" bodyClassName={list ? "flex flex-col overflow-hidden" : undefined}>
          <form
            className={cn("min-w-0 gap-4", list ? "flex min-h-0 flex-1 flex-col" : "grid grid-cols-[minmax(0,1fr)]")}
            onSubmit={(e) => {
              e.preventDefault();
              // Rendered inside another form (People's person dialog); a portal still bubbles through React.
              e.stopPropagation();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription className="text-table text-pretty">
                {replaces ? `“${replaces.title}” is marked replaced, and drafts use the new copy.` : rows.length > 1 ? "Each is added as not reviewed." : "It is added as not reviewed."}
              </DialogDescription>
            </DialogHeader>

            {!rows.length ? (
              zone(false)
            ) : one && !list ? (
              <>
                <div className="flex items-center justify-between gap-3 rounded-sm bg-surface-subtle px-3 py-2 text-table">
                  <span className="min-w-0 truncate" title={one.file.name}>
                    {one.file.name} <span className="text-tertiary tabular-nums">· {mb(one.file.size)}</span>
                  </span>
                  <Button type="button" size="sm" variant="ghost" onClick={reset} disabled={pending}>
                    Choose another
                  </Button>
                </div>
                <DocumentFields row={one} set={setRow(one.key)} person={person} tried={tried} />
                {several && zone(true)}
              </>
            ) : (
              <>
                <p aria-live="polite" className="text-meta text-muted-foreground tabular-nums">
                  {pending && run.of ? `Adding ${run.step} of ${run.of}` : rows.length === 1 ? "1 file" : `${rows.length} files`}
                </p>
                <ul className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start overflow-y-auto overscroll-contain [scrollbar-width:thin]" aria-label="Files to add">
                  {rows.map((r) => (
                    <DocumentRow key={r.key} row={r} same={same.get(r.key)} set={setRow(r.key)} remove={() => remove(r.key)} busy={pending} tried={tried} />
                  ))}
                </ul>
                {several && rows.length < FILES_PER_PRESS && !pending && zone(true)}
              </>
            )}

            {note && <p className="text-meta text-muted-foreground">{note}</p>}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (pending) stop.current = true;
                  setOpen(false);
                  if (!pending) reset();
                }}
              >
                {pending ? "Stop" : "Cancel"}
              </Button>
              <SubmitButton missing={missing} pending={pending} primary={false} hintBefore>
                {replaces ? "Replace" : pending && run.of > 1 ? `Adding ${run.of} documents…` : pressLabel(rows)}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
