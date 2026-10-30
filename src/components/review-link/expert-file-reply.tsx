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
import type { FileReading, ReadingRow } from "@/lib/review/expert-file-link";

/** The types Signet reads, for the file chooser. The server checks the bytes again. */
export const FILE_ACCEPT = ".pdf,.docx,.xlsx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/plain";
const MAX_BYTES = 15 * 1024 * 1024;
/** How often the page asks for the reading while Signet reads, and for how long. */
const POLL_MS = 3_000;
const POLL_FOR_MS = 150_000;

type Add = (form: FormData) => Promise<{ ok: boolean; message: string; id?: string }>;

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
 * D-337. Choosing a file, and putting its id in the address so the page shows Signet's reading of
 * it (and keeps showing it after a reload). One file per reply: a second choice warns first.
 */
export function useFilePick(add: Add, current: FileReading | null, rfp_id: string | null = null) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  const choose = () => {
    if (current && !current.sent && !confirming) return setConfirming(true);
    setConfirming(false);
    ref.current?.click();
  };
  const upload = (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError("This file is over 15 MB. Send a smaller file, or write your reply.");
    const form = new FormData();
    form.set("file", file);
    start(async () => {
      const r = await add(form);
      if (ref.current) ref.current.value = "";
      if (!r.ok || !r.id) return setError(r.message);
      const next = new URLSearchParams(params.toString());
      next.set("file", r.id);
      if (rfp_id) next.set("rfp", rfp_id);
      else next.delete("rfp");
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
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
  return { input, choose, pending, error, confirming, cancel: () => setConfirming(false) };
}

/** The quiet button and its one line of help. */
export function SendAFile({ pick, label = "Send a file", current }: { pick: ReturnType<typeof useFilePick>; label?: string; current: FileReading | null }) {
  return (
    <div className="flex flex-col gap-1.5">
      {pick.input}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" size="sm" pending={pick.pending} onClick={pick.choose}>
          <Paperclip aria-hidden />
          {current && !current.sent ? (current.status === "reading" ? "Send a different file" : "Send another file") : label}
        </Button>
        <span className="text-table text-muted-foreground">PDF, Word, Excel file or text. Up to 15 MB.</span>
      </span>
      {pick.confirming && current && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-table">
          <span>A new file takes the place of {current.file_name}. Lines you wrote stay.</span>
          <button type="button" className={LINK_ALONE} onClick={pick.choose}>
            Choose the new file
          </button>
          <button type="button" className={LINK_ALONE} onClick={pick.cancel}>
            Keep {current.file_name}
          </button>
        </p>
      )}
      {pick.error && <FormError className="text-table">{pick.error}</FormError>}
    </div>
  );
}

/** "From page 4:" and the file's own words. */
function Quotes({ quotes }: { quotes: ReadingRow["quotes"] }) {
  return (
    <ul className="flex flex-col gap-2">
      {quotes.map((q, i) => (
        <li key={i} className="flex flex-col gap-0.5">
          <span className="text-table text-muted-foreground">{q.page ? `From page ${q.page}:` : "From the file:"}</span>
          <q className="font-reading text-reading text-pretty">{q.text}</q>
        </li>
      ))}
    </ul>
  );
}

/** Where the reading stands, said once in a live region. */
export function ReadingStatus({ reading }: { reading: FileReading }) {
  const total = reading.rows.length;
  return (
    <p role="status" className="text-body text-pretty">
      {reading.status === "reading"
        ? "Signet is reading your file. This takes up to 1 minute. Keep this page open."
        : reading.status === "failed"
          ? reading.failure
          : total === 1
            ? reading.found
              ? "Signet found an answer to this question in your file."
              : "Signet did not find an answer to this question in your file."
            : `Signet found answers to ${reading.found} of ${total} questions in your file.`}
    </p>
  );
}

/** One question's row: the status word first, then the question; the file's lines fold under it. */
function Row({ row, line, setLine, single }: { row: ReadingRow; line: string; setLine: (v: string) => void; single: boolean }) {
  const id = useId();
  const [writing, setWriting] = useState(!row.found && !single);
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <p className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
        <span className={cn("shrink-0 text-table font-semibold sm:w-44", row.found ? "text-foreground" : "text-muted-foreground")}>{row.found ? "Found" : "Not found in your file"}</span>
        <span className="min-w-0 text-body text-pretty">{row.name}</span>
      </p>
      {row.found && (
        <details className="group" open>
          <summary className="-mx-2 flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm px-2 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform duration-(--dur-1) ease-out-ui group-open:rotate-90" />
            Lines from your file<span className="sr-only"> for {row.name}</span>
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
              {row.found ? "Your answer" : "Write one line, or send another file"}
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
  return (
    <section aria-label="Signet's reading of your file" className="flex flex-col gap-2">
      <h3 className="text-title-sm font-semibold">Signet&rsquo;s reading of your file</h3>
      <p className="text-table text-muted-foreground">
        {reading.file_name}. Signet shows only lines it found in your file. You can send without agreeing.
      </p>
      <ReadingStatus reading={reading} />
      {reading.status === "read" && (
        <ol className="-mx-4 flex flex-col divide-y divide-divider border-y border-divider">
          {reading.rows.map((r) => (
            <Row key={r.sme_question_id} row={r} line={lines[r.sme_question_id] ?? ""} setLine={(v) => setLine(r.sme_question_id, v)} single={single} />
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * D-337. An RFP card's "Send a file" on a link with several questions: one file read against every
 * open question on the card, then one send for them all. A question the file does not answer takes
 * a line, or stays open for later.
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
  send: (expert_file_read_id: string, lines: Record<string, string>) => Promise<{ ok: boolean; message: string }>;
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
      const r = await send(live.expert_file_read_id, lines);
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
      <SendAFile pick={pick} current={live} label="Answer these with one file" />
      {live && (
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <ReadingList reading={live} lines={lines} setLine={(id, v) => setLines((l) => ({ ...l, [id]: v }))} />
          {live.status === "reading" && <p className="text-table text-muted-foreground">Signet is still reading. Your file will be sent without it.</p>}
          {error && <FormError className="text-body">{error}</FormError>}
          <SubmitButton missing={null} pending={pending} keys={null} primary={false} className="h-12 w-full text-title-sm sm:w-auto sm:self-start sm:px-6">
            Send my reply
          </SubmitButton>
          <p className="text-table text-muted-foreground">TSI gets your file, your lines and the lines Signet found. Nothing is sent to the buyer.</p>
        </form>
      )}
    </div>
  );
}
