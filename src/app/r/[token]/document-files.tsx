"use client";

import { Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { FILE_ACCEPT, FILES_PER_REPLY, uploadTo } from "@/components/review-link/expert-file-reply";
import { removeDocumentFileAction } from "./actions";
import { EXPERT_FILE_MAX_BYTES, EXPERT_FILE_MAX_MB } from "@/lib/review/expert-file-limits";

/** Said under the button: what happens to a file, and the limits the server holds too. */
export const DOCUMENT_FILE_HELP = `Signet keeps it for TSI and does not read it. Up to ${FILES_PER_REPLY} files, ${EXPERT_FILE_MAX_MB} MB each.`;

/**
 * D-399. Files beside the one answer of a section sent "only confirm", most often the buyer's form,
 * completed and signed. Each saves when chosen, like the answer; Remove takes it off the answer. The
 * button never turns off: a file over the limit is refused with the reason.
 */
export function DocumentFiles({
  token,
  documentId,
  files,
  readOnly,
  sender,
  label = "Add a file",
  primary = false,
}: {
  token: string;
  documentId: string;
  files: Array<{ id: string; name: string }>;
  readOnly: boolean;
  sender: string;
  /** D-412: a form to fill in says "Upload completed copy", the page's one main act. */
  label?: string;
  primary?: boolean;
}) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [, startRemove] = useTransition();

  const upload = async (file: File | undefined) => {
    if (ref.current) ref.current.value = "";
    if (!file) return;
    setError(null);
    setNote(null);
    if (file.size > EXPERT_FILE_MAX_BYTES) return setError(`This file is over ${EXPERT_FILE_MAX_MB} MB. Save a smaller copy, or send it to ${sender}.`);
    if (files.length >= FILES_PER_REPLY) return setError(`You can add up to ${FILES_PER_REPLY} files. Remove one to add another.`);
    setBusy(true);
    const form = new FormData();
    form.set("file", file);
    const r = await uploadTo(`/r/${encodeURIComponent(token)}/upload?doc=${encodeURIComponent(documentId)}`)(form);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setNote(`Saved ${file.name}.`);
    router.refresh();
  };

  const remove = (id: string) => {
    setError(null);
    setNote(null);
    setRemoving(id);
    startRemove(async () => {
      const r = await removeDocumentFileAction(token, documentId, id).catch(() => ({ ok: false, message: "It was not removed. Check your connection, then try again." }));
      setRemoving(null);
      if (!r.ok) return setError(r.message);
      setNote(r.message);
      router.refresh();
    });
  };

  if (readOnly && !files.length) return null;
  return (
    <div className="flex flex-col gap-2">
      {files.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Your files">
          {files.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-muted/50 px-3 py-1.5">
              <Paperclip aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 text-table [overflow-wrap:anywhere]">{f.name}</span>
              {!readOnly && (
                <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-8" onClick={() => remove(f.id)} pending={removing === f.id}>
                  Remove<span className="sr-only"> {f.name}</span>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <>
          <input ref={ref} type="file" accept={FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} />
          <Button type="button" variant={primary && !files.length ? "default" : "outline"} className="min-h-11 w-fit sm:min-h-9" onClick={() => ref.current?.click()} pending={busy}>
            {files.length && primary ? "Upload another copy" : label}
          </Button>
          <p className="text-meta text-pretty text-muted-foreground">{DOCUMENT_FILE_HELP}</p>
        </>
      )}
      {error && <FormError inline>{error}</FormError>}
      <p aria-live="polite" className="text-meta text-muted-foreground empty:hidden">
        {note}
      </p>
    </div>
  );
}
