"use client";

import { Paperclip } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { FILE_ACCEPT, uploadTo } from "@/components/review-link/expert-file-reply";
import { removeExpertFileAction } from "@/app/rfps/[rfp_id]/review/actions";
import { lineWhere } from "@/lib/review/file-reply";
import { linesForBox, type WriterFile, type WriterFiles } from "@/lib/review/writer-file-words";
import { actorName } from "@/lib/shell/people";
import { cn } from "@/lib/utils";

const MAX_BYTES = 15 * 1024 * 1024;
const LIMIT = 5;
const POLL_MS = 3_000;
const POLL_FOR_MS = 150_000;

const stateWords = (f: WriterFile) => (f.status === "reading" ? "Reading" : f.status === "read" ? "Done reading" : f.status === "kept" ? "Saved, not read by Signet" : "Could not be read");

/** A file's name cut in the middle on a narrow screen, so its end and type stay in view. */
function FileName({ name }: { name: string }) {
  const cut = Math.max(name.length - 12, 0);
  return (
    <span className="flex min-w-0">
      <span className="truncate">{name.slice(0, cut)}</span>
      <span className="shrink-0 whitespace-pre">{name.slice(cut)}</span>
    </span>
  );
}

/** The line shown above the record box once "Put these lines in the box" filled it. */
export const filledWords = (w: Pick<WriterFiles, "lines" | "expert">) =>
  `These are lines Signet found in ${new Set(w.lines.map((l) => l.file_name)).size > 1 ? "the files" : "the file"}. ${w.expert.first} has not confirmed them.`;

/** The files that go with the answer when it is recorded: every listed file Signet could read, or the gate's kept files. */
export const recordedWith = (w: WriterFiles | undefined) => (w ? w.files.filter((f) => f.status !== "failed").map((f) => f.id) : []);

/**
 * D-337b2. Under the record box on an open expert question: "Add a file the expert sent", the files a
 * writer added for this expert (up to five, each with Remove), and Signet's reading of them for this
 * question, labelled as Signet's, never the expert's words. "Put these lines in the box" only fills
 * the box; nothing is recorded until the writer presses Record answer. On a gate question a file is
 * kept and never read.
 */
export function ExpertFiles({ rfpId, questionId, files, onUse, names }: { rfpId: string; questionId: string; files: WriterFiles; onUse: (text: string) => void; names?: Map<string, string> }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [pending, start] = useTransition();
  const [removing, startRemove] = useTransition();
  const first = files.expert.first;
  const many = files.files.length > 1;

  const reading = files.status === "reading";
  useEffect(() => {
    if (!reading) return;
    const began = Date.now();
    const t = setInterval(() => {
      if (Date.now() - began > POLL_FOR_MS) return clearInterval(t);
      router.refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [reading, router]);

  const choose = () => {
    setError(null);
    if (files.full) return setLimited(true);
    ref.current?.click();
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError("This file is over 15 MB. Send a smaller file, or paste what they said.");
    const form = new FormData();
    form.set("file", file);
    start(async () => {
      const r = await uploadTo(`/rfps/${rfpId}/expert-files/upload?q=${encodeURIComponent(questionId)}`)(form);
      if (ref.current) ref.current.value = "";
      if (!r.ok) return setError(r.message);
      router.refresh();
    });
  };
  const remove = (f: WriterFile) => {
    if (removing) return;
    setError(null);
    setLimited(false);
    startRemove(async () => {
      const r = await removeExpertFileAction(rfpId, f.id);
      if (!r.ok) return setError(r.message);
      router.refresh();
    });
  };

  return (
    <section aria-label="Files the expert sent" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <input ref={ref} type="file" accept={FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} />
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button type="button" variant="outline" size="sm" pending={pending} onClick={choose}>
            <Paperclip aria-hidden />
            {files.files.length ? "Add another file" : "Add a file the expert sent"}
          </Button>
          {limited && files.full ? (
            <span role="status" className="text-table text-pretty">
              You can add up to {LIMIT} files. Remove a file to add another.
            </span>
          ) : (
            <span className="text-table text-pretty text-muted-foreground">
              {files.gate ? "Optional. Signet keeps the file and does not read it." : `PDF, Word, Excel file or text. Up to 15 MB. Signet reads it to find answers to ${first}’s open questions.`}
            </span>
          )}
        </span>
        {error && <FormError className="text-table">{error}</FormError>}
      </div>

      {files.files.length > 0 && (
        <section aria-labelledby={`files-${questionId}`} className="flex flex-col gap-1">
          <h3 id={`files-${questionId}`} className="text-table font-semibold">
            Files {first} sent
          </h3>
          <ul className="-mx-4 flex flex-col divide-y divide-divider border-y border-divider">
            {files.files.map((f) => (
              <li key={f.id} className="flex min-h-11 items-center gap-3 px-4 py-1">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex min-w-0 flex-col sm:flex-row sm:items-center sm:gap-3">
                    <FileName name={f.name} />
                    <span className="shrink-0 text-table text-muted-foreground">{stateWords(f)}</span>
                  </span>
                  <span className="text-meta text-muted-foreground">Added by {actorName(f.added_by, names)}</span>
                  {f.failure && <span className="text-table text-pretty text-muted-foreground">{f.failure}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-4">
                  <a href={`/rfps/${rfpId}/expert-files/${f.id}`} download className={cn(LINK_ALONE, "inline-flex min-h-11 items-center text-table")}>
                    Download<span className="sr-only"> {f.name}</span>
                  </a>
                  <button type="button" className={cn(LINK_ALONE, "inline-flex min-h-11 items-center text-table")} onClick={() => remove(f)}>
                    Remove<span className="sr-only"> {f.name}</span>
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="text-table text-pretty text-muted-foreground">
            {files.gate
              ? "Remove takes the file off this question."
              : `Remove takes the file out of the reading for all of ${first}’s open questions on this RFP. A question that already has this file in its recorded answer keeps it.`}
          </p>
        </section>
      )}

      {files.files.length > 0 && !files.gate && <Reading files={files} many={many} onUse={onUse} />}
    </section>
  );
}

/** Signet's reading of the files for this one question, said as Signet's. */
function Reading({ files, many, onUse }: { files: WriterFiles; many: boolean; onUse: (text: string) => void }) {
  const title = many ? "Signet’s reading of the files" : "Signet’s reading of the file";
  const these = many ? "these files" : "this file";
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-table font-semibold">{title}</h3>
      <p role="status" className="text-body text-pretty">
        {files.status === "reading"
          ? `Signet is reading ${many ? "the files" : "the file"}. This takes up to 1 minute.`
          : files.status === "failed"
            ? `Signet could not read ${these}. Download ${many ? "them to read them" : "it to read it"} yourself, or paste what ${files.expert.first} said.`
            : files.lines.length
              ? "Found"
              : `Not found in ${these}.`}
      </p>
      {files.status !== "reading" && files.lines.length > 0 && (
        <>
          <ul className="flex flex-col gap-2">
            {files.lines.map((l, i) => (
              <li key={i} className="flex flex-col gap-0.5">
                <span className="text-table text-pretty text-muted-foreground">{lineWhere(l.page, many ? l.file_name : null)}:</span>
                <q className="font-reading text-reading text-pretty">{l.text}</q>
              </li>
            ))}
          </ul>
          <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => onUse(linesForBox(files))}>
            Put these lines in the box
          </Button>
        </>
      )}
      {files.status !== "reading" && files.lines.length > 0 && <p className="text-table text-pretty text-muted-foreground">Signet&rsquo;s reading. It is not the expert&rsquo;s words.</p>}
    </section>
  );
}
