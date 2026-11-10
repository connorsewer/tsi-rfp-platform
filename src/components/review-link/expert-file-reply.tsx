"use client";

import { ChevronRight, Paperclip } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { SubmitButton } from "@/components/tsi/submit-button";
import { FormError } from "@/components/tsi/form-error";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { scrollBehavior } from "@/lib/shell/motion";
import { cn } from "@/lib/utils";
import type { FileReading, ReadingRow, ReplyFile } from "@/lib/review/expert-file-link";
import { lineWhere } from "@/lib/review/file-reply";
import { EXPERT_FILE_MAX_BYTES, EXPERT_FILE_MAX_MB, EXPERT_FILES_PER_REPLY } from "@/lib/review/expert-file-limits";

/** The types Signet reads, for the file chooser. The server checks the bytes again. */
export const FILE_ACCEPT = ".pdf,.docx,.xlsx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain";
/** How often the page asks for the reading while Signet reads, and for how long. */
const POLL_MS = 3_000;
const POLL_FOR_MS = 150_000;

type Add = (form: FormData) => Promise<{ ok: boolean; message: string; id?: string }>;

/** D-337b1: files one reply may carry. The server holds the same limit. */
export const FILES_PER_REPLY = EXPERT_FILES_PER_REPLY;
const LIMIT_WORDS = `You can send up to ${FILES_PER_REPLY} files in one reply. Remove a file to add another.`;

/** Posts the file to the link's upload route (`/r/<token>/upload`), which answers JSON. */
export const uploadTo =
  (url: string): Add =>
  async (form) => {
    try {
      const res = await fetch(url, { method: "POST", body: form });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; id?: string } | null;
      return { ok: !!body?.ok, message: body?.message ?? "Signet cannot open this file. Send it again, or write your reply.", id: body?.id };
    } catch {
      return { ok: false, message: "The file did not reach Signet. Check your connection, then send it again." };
    }
  };

/**
 * D-337. Choosing files, and putting their ids in the address so the page shows Signet's reading of
 * them (and keeps showing it after a reload). D-337b1: a new file joins the reply, up to five;
 * Remove takes one out of the reply (TSI keeps what was uploaded).
 */
export function useFilePick(add: Add, current: FileReading | null, rfp_id: string | null = null) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [pending, start] = useTransition();
  const live = current && !current.sent ? current.files.map((f) => f.expert_file_read_id) : [];
  const full = live.length >= FILES_PER_REPLY;

  const go = (ids: string[]) => {
    const next = new URLSearchParams(params.toString());
    if (ids.length) next.set("file", ids.join(","));
    else next.delete("file");
    if (ids.length && rfp_id) next.set("rfp", rfp_id);
    else next.delete("rfp");
    const q = next.toString();
    router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const choose = () => {
    if (full) return setLimited(true);
    ref.current?.click();
  };
  const remove = (id: string) => {
    setLimited(false);
    go(live.filter((x) => x !== id));
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > EXPERT_FILE_MAX_BYTES) return setError(`This file is over ${EXPERT_FILE_MAX_MB} MB. Send a smaller file, or write your reply.`);
    const form = new FormData();
    form.set("file", file);
    start(async () => {
      const r = await add(form);
      if (ref.current) ref.current.value = "";
      if (!r.ok || !r.id) return setError(r.message);
      go([...live, r.id]);
    });
  };

  // While Signet reads, the page asks again every few seconds. A page read is not a post, so it never counts against the link.
  const reading = current?.status === "reading";
  useEffect(() => {
    if (!reading) return;
    const began = Date.now();
    const t = setInterval(() => {
      if (Date.now() - began > POLL_FOR_MS) return clearInterval(t);
      router.refresh();
    }, POLL_MS);
    return () => clearInterval(t);
  }, [reading, router]);

  const input = <input ref={ref} type="file" accept={FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => upload(e.target.files?.[0])} />;
  return { input, choose, remove, pending, error, limited: limited && full, ids: live };
}

/** The quiet button and its one line of help; at five files, the limit said beside it until a file is removed. */
export function SendAFile({ pick, label = "Add a file", help = `PDF, Word, Excel file or text. Up to ${EXPERT_FILE_MAX_MB} MB.` }: { pick: ReturnType<typeof useFilePick>; label?: string; help?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      {pick.input}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" size="sm" pending={pick.pending} onClick={pick.choose}>
          <Paperclip aria-hidden />
          {pick.ids.length ? "Add another file" : label}
        </Button>
        {pick.limited ? (
          <span role="status" className="text-table text-pretty">
            {LIMIT_WORDS}
          </span>
        ) : (
          <span className="text-table text-muted-foreground">{help}</span>
        )}
      </span>
      {pick.error && <FormError className="text-table">{pick.error}</FormError>}
    </div>
  );
}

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

const fileState = (f: ReplyFile, sent: boolean) =>
  sent ? "Sent" : f.status === "reading" ? "Reading" : f.status === "read" ? "Done reading" : f.status === "kept" ? "Saved, not read by Signet" : "Could not be read";

/** D-337b1. The reply's files, one row each, with where each stands and, before the send, Remove. */
export function YourFiles({ reading, pick, note }: { reading: FileReading; pick: ReturnType<typeof useFilePick>; note: string }) {
  return (
    <section aria-label="Your files" className="flex flex-col gap-1">
      <h3 className="text-table font-semibold">Your files</h3>
      <ul className="-mx-4 flex flex-col divide-y divide-divider border-y border-divider">
        {reading.files.map((f) => (
          <li key={f.expert_file_read_id} className="flex min-h-11 items-center gap-3 px-4 py-1">
            <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
              <FileName name={f.file_name} />
              <span className="shrink-0 text-table text-muted-foreground">{fileState(f, reading.sent)}</span>
            </span>
            {!reading.sent && (
              <button type="button" className={cn(LINK_ALONE, "inline-flex min-h-11 shrink-0 items-center text-table")} onClick={() => pick.remove(f.expert_file_read_id)}>
                Remove<span className="sr-only"> {f.file_name}</span>
              </button>
            )}
          </li>
        ))}
      </ul>
      {!reading.sent && <p className="text-table text-pretty text-muted-foreground">Remove takes a file out of this reply. TSI keeps a copy of what you uploaded.</p>}
      <p className="text-table text-pretty text-muted-foreground">{note}</p>
    </section>
  );
}

/** "From page 4:" and the file's own words. */
function Quotes({ quotes }: { quotes: ReadingRow["quotes"] }) {
  return (
    <ul className="flex flex-col gap-2">
      {quotes.map((q, i) => (
        <li key={i} className="flex flex-col gap-0.5">
          <span className="text-table text-pretty text-muted-foreground">{lineWhere(q.page, q.file_name)}:</span>
          <q className="font-reading text-reading text-pretty">{q.text}</q>
        </li>
      ))}
    </ul>
  );
}

/** Where the reading stands across the reply's files, said once in a live region. */
export function ReadingStatus({ reading }: { reading: FileReading }) {
  const total = reading.rows.length;
  const many = reading.files.length > 1;
  const files = many ? "your files" : "your file";
  const failedLine = reading.failed ? ` ${reading.failed === 1 ? "1 file" : `${reading.failed} files`} could not be read.` : "";
  return (
    <p role="status" className="text-body text-pretty">
      {reading.status === "reading"
        ? `Signet is reading ${files}. This takes up to 1 minute. Keep this page open.`
        : reading.status === "failed"
          ? many
            ? "Signet could not read these files. You can still send them, or write your reply."
            : reading.files[0]?.failure
          : reading.failed
            ? `Signet found answers to ${reading.found} of ${total} ${total === 1 ? "question" : "questions"} in the files it read.${failedLine}`
            : total === 1
              ? reading.found
                ? `Signet found an answer to this question in ${files}.`
                : `Signet did not find an answer to this question in ${files}.`
              : `Signet found answers to ${reading.found} of ${total} questions in ${files}.`}
    </p>
  );
}

/** One question's row: the status word first, then the question; the file's lines fold under it. */
function Row({ row, line, setLine, single, many }: { row: ReadingRow; line: string; setLine: (v: string) => void; single: boolean; many: boolean }) {
  const id = useId();
  const [writing, setWriting] = useState(!row.found && !single);
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <p className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
        <span className={cn("shrink-0 text-table font-semibold sm:w-44", row.found ? "text-foreground" : "text-muted-foreground")}>{row.found ? "Found" : many ? "Not found in your files" : "Not found in your file"}</span>
        <span className="min-w-0 text-body text-pretty">{row.name}</span>
      </p>
      {row.found && (
        <details className="group" open>
          <summary className="-mx-2 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm px-2 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90" />
            {many ? "Lines from your files" : "Lines from your file"}<span className="sr-only"> for {row.name}</span>
          </summary>
          <div className="pt-1 pl-6">
            <Quotes quotes={row.quotes} />
          </div>
        </details>
      )}
      {!single &&
        (writing ? (
          <span className="flex flex-col gap-1">
            <label htmlFor={id} className="text-table text-muted-foreground">
              {row.found ? "Your answer" : "Write one line, or add another file"}
              <span className="sr-only"> for {row.name}</span>
            </label>
            <Textarea id={id} value={line} onChange={(e) => setLine(e.target.value)} className="min-h-16 font-reading text-base pointer-fine:text-reading" />
          </span>
        ) : (
          <button type="button" className={cn(LINK_ALONE, "w-fit text-table")} onClick={() => setWriting(true)}>
            This is not correct. Write my answer<span className="sr-only"> for {row.name}</span>
          </button>
        ))}
    </li>
  );
}

/** Signet's reading, labelled as Signet's, never as the expert's answer. */
export function ReadingList({ reading, lines, setLine, single = false }: { reading: FileReading; lines: Record<string, string>; setLine: (id: string, v: string) => void; single?: boolean }) {
  const many = reading.files.length > 1;
  const title = many ? "Signet\u2019s reading of your files" : "Signet\u2019s reading of your file";
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-title-sm font-semibold">{title}</h3>
      <ReadingStatus reading={reading} />
      {reading.status === "read" && (
        <ol className="-mx-4 flex flex-col divide-y divide-divider border-y border-divider">
          {reading.rows.map((r) => (
            <Row key={r.sme_question_id} row={r} line={lines[r.sme_question_id] ?? ""} setLine={(v) => setLine(r.sme_question_id, v)} single={single} many={many} />
          ))}
        </ol>
      )}
    </section>
  );
}

/** The note under "Your files": what Signet shows, said once. */
export const READING_NOTE = "Signet shows only lines it found in your files. You can send without agreeing.";

/**
 * D-337. An RFP card's "Answer these with files" on a link with several questions: up to five files
 * (D-337b1), each read against every open question on the card, then one send for them all. A
 * question the files do not answer takes a line, or stays open for later.
 */
export function CardFileReply({
  reading,
  upload,
  send,
  rfp_id,
}: {
  reading: FileReading | null;
  /** On a person's page, the RFP card this sits on. */
  rfp_id: string | null;
  /** The link's upload route. */
  upload: string;
  send: (expert_file_read_ids: string[], lines: Record<string, string>) => Promise<{ ok: boolean; message: string }>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const pick = useFilePick(uploadTo(upload), reading, rfp_id);
  const [lines, setLines] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const live = reading && !reading.sent ? reading : null;

  const submit = () => {
    if (!live || pending) return;
    setError(null);
    start(async () => {
      const r = await send(live.files.map((f) => f.expert_file_read_id), lines);
      if (!r.ok) return setError(r.message);
      setDone(r.message);
      setLines({});
      window.scrollTo({ top: 0, behavior: scrollBehavior() });
      router.replace(pathname, { scroll: false });
      router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-3 border-t border-divider px-4 py-3">
      {done && (
        <p role="status" className="text-body">
          {done}
        </p>
      )}
      {live && <YourFiles reading={live} pick={pick} note={READING_NOTE} />}
      <SendAFile pick={pick} label="Answer these with files" />
      {live && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <ReadingList reading={live} lines={lines} setLine={(id, v) => setLines((l) => ({ ...l, [id]: v }))} />
          {live.status === "reading" && <p className="text-table text-muted-foreground">Signet is still reading. Your files will be sent without its reading.</p>}
          {error && <FormError className="text-body">{error}</FormError>}
          <SubmitButton missing={null} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6">
            Send my reply
          </SubmitButton>
          <p className="text-table text-muted-foreground">TSI gets your files, your lines and the lines Signet found. Nothing is sent to the buyer.</p>
        </form>
      )}
    </div>
  );
}
