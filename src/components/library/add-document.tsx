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
import { FILES_PER_PRESS, personal, pressLabel, pressMissing, pressSaid, rowFor, toAdd, type UploadRow } from "@/lib/library/upload-rows";
import type { DocType } from "@/lib/retrieve/import/document-classify";
import { cn } from "@/lib/utils";
import { DocumentFields, DocumentRow, mb } from "./add-document-row";

type Add = (fd: FormData) => Promise<{ ok: boolean; message: string; id?: string; duplicate?: boolean }>;

const newKey = () => crypto.randomUUID();

/**
 * D-097. Add a document to the library: pick a file, check what its name says it is, add it.
 * The dialog reads the name the same way the folder import does (document-classify.ts), so the
 * fields arrive filled and a person only corrects what's wrong. With `replaces`, the new copy
 * retires the one open on the page. With `person`, it adds a resume or bio for that person.
 *
 * D-639: from the Library, it takes several files at once (`FILES_PER_PRESS`). Each file is one row and one call to
 * `add`, so each keeps its own checks and limit, and one that fails never stops the rest. One press shares one batch
 * id, and its Undo takes back every document the press added.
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
  const input = useRef<HTMLInputElement>(null);
  const ids = { file: useId(), hint: useId() };
  // Only Add a document from the Library takes several; a person's file and a newer copy are one file each.
  const several = !replaces && !person;

  const pick = (list: FileList | null | undefined) => {
    setError(null);
    setNote(null);
    const files = [...(list ?? [])];
    if (!files.length) return;
    const room = several ? FILES_PER_PRESS - rows.length : 1;
    const taken = files.slice(0, Math.max(0, room));
    if (files.length > taken.length) setNote(`Add up to ${FILES_PER_PRESS} files at a time.`);
    const made = taken.map((f) => rowFor(f, newKey(), { person, replaces }));
    // One file only: a file the library cannot take is said, as before, and the picker stays.
    if (!several && made[0]?.refused) return setError(made[0].said);
    setRows((now) => (several ? [...now, ...made] : made));
    if (input.current) input.current.value = "";
  };

  const reset = () => {
    setRows([]);
    setError(null);
    setNote(null);
    setTried(false);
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
    // One batch per press, so its Undo takes back what this press added and nothing else.
    const batch = several ? crypto.randomUUID() : null;
    start(async () => {
      let added = 0;
      let already = 0;
      let last: string | null = null;
      let lastSaid = "";
      // One file at a time: each call stays under the server's size limit, and each row shows its own result.
      for (const row of go) {
        setRows((now) => now.map((r) => (r.key === row.key ? { ...r, state: "adding", said: null } : r)));
        const r = await send(row, batch);
        const dup = r.ok && "duplicate" in r && !!r.duplicate;
        lastSaid = r.message;
        if (r.ok && r.id) {
          last = r.id;
          if (dup) already++;
          else added++;
        }
        setRows((now) => now.map((x) => (x.key === row.key ? { ...x, state: !r.ok || !r.id ? "failed" : dup ? "already" : "added", said: r.message, id: r.id ?? null } : x)));
      }
      router.refresh();
      const failed = go.length - added - already;
      const said = pressSaid(added, already);
      const undo = batch && added ? () => undoDocumentBatchAction({ batch_id: batch }) : null;

      // One file, as before: it opens the entry it made, or the copy already there.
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
      // Some did not go in: the added ones leave the list, the rest stay to fix and press again.
      if (undo) offer({ message: said, undo });
      setRows((now) => now.filter((r) => r.state !== "added" && r.state !== "already"));
      setError(failed === 1 ? "1 file was not added. Fix it and press again." : `${failed} files were not added. Fix them and press again.`);
      setTried(false);
    });
  };

  const title = replaces ? "Replace with a newer copy" : person ? `Add a resume or bio for ${person}` : "Add a document";
  const one = rows.length === 1 ? rows[0] : null;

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
          if (pending) return;
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <form
            className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4"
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
            ) : one && one.state !== "failed" && one.state !== "already" && one.state !== "added" ? (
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
                <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] max-h-[55dvh] overflow-y-auto" aria-label="Files to add">
                  {rows.map((r) => (
                    <DocumentRow key={r.key} row={r} set={setRow(r.key)} remove={() => remove(r.key)} busy={pending} tried={tried} />
                  ))}
                </ul>
                {several && rows.length < FILES_PER_PRESS && !pending && zone(true)}
              </>
            )}

            {note && <p className="text-meta text-muted-foreground">{note}</p>}
            {error && <FormError>{error}</FormError>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <SubmitButton missing={missing} pending={pending} primary={false} hintBefore>
                {replaces ? "Replace" : pressLabel(rows)}
              </SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
