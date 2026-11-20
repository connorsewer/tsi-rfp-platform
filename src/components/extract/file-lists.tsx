"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import { Check } from "lucide-react";
import { ReadTheRfpAgain } from "./read-the-rfp-again";
import { cn } from "@/lib/utils";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { useZone } from "@/components/shell/zone";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { FileReadView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { scanSummary } from "@/lib/ingest/passages/scan-bands";
import { formatDeadlineTime } from "@/lib/rfp/dates";

type Confirm = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/** A file that waits on a person: its list not confirmed, not read whole, or rows or words still to check. */
export const needsPerson = (r: FileReadView) => !r.confirmed || !r.complete || r.to_confirm > 0 || r.read_once > 0 || (r.scan?.words_open ?? 0) > 0;

/**
 * D-196, D-376. The files the requirements come from, over the list. One lead (DESIGN.md rule 3): the first file that
 * waits on a person, unboxed, with its one act (Confirm, or Read the RFP again while it is not read whole), whose name
 * the confirm records, and one hairline line per thing still open on it. Every other file is one quiet line; a
 * confirmed file is one signed line. A writer's confirm button is always live; a list that can't be confirmed yet says
 * what comes first beside it, and refuses if pressed (interaction.md).
 */
export function FileLists({
  rfpId,
  reads,
  confirm,
  actorName,
  reread,
  checking,
  onCheck,
  only,
  onEveryFile,
  gated,
}: {
  rfpId: string;
  reads: FileReadView[];
  /** Left out for a viewer. */
  confirm?: Confirm;
  /** Who a confirm records as, until the signed-in name is known. */
  actorName: string;
  /** Read the RFP again, the lead's act while its file is not read whole; left out for a viewer. */
  reread?: (rfp_id: string, anyway?: boolean) => Promise<{ ok: boolean; message: string; anyway?: boolean }>;
  /** The list shows only one file's rows the two reads differ on ("differ"), or its scanned rows whose words wait on a check ("words"). No file: every file's. */
  checking: { mode: "differ" | "words"; file: string | null } | null;
  onCheck: (mode: "differ" | "words", file: string) => void;
  /** The one file the list is narrowed to, and the way back to every file's rows. */
  only: string | null;
  onEveryFile: () => void;
  /** Draft waits on confirmed lists on this RFP (D-196). */
  gated: boolean;
}) {
  const zone = useZone();
  if (!reads.length) return null;
  const lead = reads.find(needsPerson) ?? null;
  const rest = reads.filter((r) => r !== lead);
  return (
    <ul aria-label="Requirements by file" className="mt-1 flex flex-col gap-1 text-table">
      {lead && (
        <li>
          <Lead rfpId={rfpId} r={lead} confirm={confirm} actorName={actorName} reread={reread} checking={checking} onCheck={onCheck} only={only} onEveryFile={onEveryFile} gated={gated} />
        </li>
      )}
      {rest.map((r) => {
        const signed = !!r.confirmed && !needsPerson(r);
        return (
          // D-376: the name, then one muted line of facts; on a phone the facts go under the name, so no "·" is left alone at a wrap.
          <li key={r.package_item_id} className="flex min-w-0 flex-col gap-x-1.5 text-meta text-muted-foreground pointer-coarse:min-h-11 pointer-coarse:justify-center sm:flex-row sm:flex-wrap sm:items-center">
            <span className="flex max-w-full min-w-0 items-center gap-1.5 text-foreground">
              {signed && <Check aria-hidden className="size-3.5 shrink-0" />}
              <span className="min-w-0 truncate">{r.name}</span>
            </span>
            <span className="tabular-nums">
              <span aria-hidden className="max-sm:hidden">· </span>
              {count(r.rows, "row")} · <span>{signed ? `Confirmed by ${r.confirmed!.by} · ${formatDeadlineTime(r.confirmed!.at, null, null, zone)}` : "not confirmed yet"}</span>
            </span>
            {only === r.package_item_id && (
              <button type="button" onClick={onEveryFile} className="rounded-xs font-semibold text-foreground underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring">
                Show every file
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const CHECK = "rounded-xs font-semibold text-gov-unverified underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring";
/** One thing still open on the lead's file, under a hairline. */
const LINE = "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 border-t border-border py-1.5 text-meta text-muted-foreground pointer-coarse:min-h-11";

function Lead({
  rfpId,
  r,
  confirm,
  actorName,
  reread,
  checking,
  onCheck,
  only,
  onEveryFile,
  gated,
}: {
  rfpId: string;
  r: FileReadView;
  confirm?: Confirm;
  actorName: string;
  reread?: (rfp_id: string, anyway?: boolean) => Promise<{ ok: boolean; message: string; anyway?: boolean }>;
  checking: { mode: "differ" | "words"; file: string | null } | null;
  onCheck: (mode: "differ" | "words", file: string) => void;
  only: string | null;
  onEveryFile: () => void;
  gated: boolean;
}) {
  const zone = useZone();
  const unread = r.passages - r.accounted;
  // What the list shows for this file: its "to confirm" turns into the way back to all of its rows.
  const mine = checking && (checking.file ?? r.package_item_id) === r.package_item_id ? checking.mode : null;
  const state = r.complete ? "all pages read" : r.message ? r.message : unread ? `${unread.toLocaleString()} of ${count(r.passages, "passage")} not read yet` : "not read whole";
  // What comes before a confirm. Rows read once keep a read from being whole, so they can't be confirmed away.
  const first = !r.complete ? (reread ? null : "It can be confirmed once it is read whole.") : r.to_confirm > 0 ? `Confirm the ${count(r.to_confirm, "type")} first.` : r.scan && r.scan.words_open > 0 ? `Check the words of ${count(r.scan.words_open, "row")} first.` : null;
  const quiet = [
    r.earlier ? `Read again since ${r.earlier.by} confirmed it on ${formatDeadlineTime(r.earlier.at, null, null, zone)}.` : "",
    confirm ? (first ?? (r.complete ? "Check the rows against the RFP's pages, then confirm." : "")) : "Not confirmed yet. Only writers confirm the list.",
    gated ? "Drafting from this file waits until it is read and confirmed." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <section aria-label={r.name} className="flex min-w-0 flex-col gap-1.5">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="max-w-full min-w-0 truncate text-body font-semibold">{r.name}</span>
        {/* One muted line that wraps as a unit, never a dot alone at the start of a line (D-376, Design). */}
        <span className="inline-block text-muted-foreground tabular-nums">
          {count(r.rows, "row")} · <span className={cn(!r.complete && "text-attention")}>{state}</span>
        </span>
        {only === r.package_item_id && !mine && (
          <button type="button" onClick={onEveryFile} className="rounded-xs font-semibold underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring">
            Show every file
          </button>
        )}
      </p>
      {r.confirmed ? (
        // A person's mark reads neutral, never green.
        <p className="flex items-center gap-1 text-meta">
          <Check aria-hidden className="size-3.5 shrink-0" />
          Confirmed by {r.confirmed.by} · {formatDeadlineTime(r.confirmed.at, null, null, zone)}
        </p>
      ) : !r.complete && reread ? (
        // D-376: while the file is not read whole, reading it again is the one thing to do, so it is the lead's act.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <ReadTheRfpAgain rfpId={rfpId} reread={reread} variant="default" />
          {quiet && <span className="text-meta text-muted-foreground">{quiet}</span>}
        </div>
      ) : confirm ? (
        <ConfirmList rfpId={rfpId} file={r} confirm={confirm} actorName={actorName} quiet={quiet} />
      ) : (
        <p className="text-meta text-muted-foreground">{quiet}</p>
      )}
      <div className="flex flex-col">
        {(r.to_confirm > 0 || mine === "differ") && (
          <p className={LINE}>
            <button type="button" aria-pressed={mine === "differ"} onClick={() => onCheck("differ", r.package_item_id)} className={CHECK}>
              {mine === "differ" ? "Show every row" : `${r.to_confirm} to confirm type`}
            </button>
            <span>The two reads gave these rows different types.</span>
          </p>
        )}
        {r.scan && (r.scan.words_open > 0 || mine === "words") && (
          <p className={LINE}>
            <button type="button" aria-pressed={mine === "words"} onClick={() => onCheck("words", r.package_item_id)} className={CHECK}>
              {mine === "words" ? "Show every row" : `${r.scan.words_open} to confirm words`}
            </button>
            <span>Their words were read from scanned pages.</span>
          </p>
        )}
        {r.read_once > 0 && <p className={cn(LINE, "text-attention")}>{count(r.read_once, "row")} read once, not checked by the second read</p>}
        {r.scan && (
          <div className={LINE}>
            <ScanLine rfpId={rfpId} scan={r.scan} canReread={!!reread} />
          </div>
        )}
        {r.lost_letters && (
          <div className={LINE}>
            <LostLetters lost={r.lost_letters} />
          </div>
        )}
      </div>
    </section>
  );
}

/** D-352: a removed row named by its first words, in its Put back name and the Remove toast. */
export const firstWords = (text: string) => (text.length > 40 ? `${text.slice(0, 40).replace(/\s+\S*$/, "")}…` : text);

/**
 * How a file's scanned pages were read, one muted line under the file's own. A page that gave no words folds
 * under it with something to press (a clearer copy goes in on Files). While the pages are read the job tray's spinner is the only one.
 */
function ScanLine({ rfpId, scan, canReread }: { rfpId: string; scan: NonNullable<FileReadView["scan"]>; canReread: boolean }) {
  const scanned = scan.pictures + scan.layers + scan.pending + scan.not_read.length;
  if (scan.reading) return <p className="text-meta text-muted-foreground">Reading {count(scan.pending || scanned, "scanned page")}</p>;
  const pages = (n: number[]) => (n.length === 1 ? `page ${n[0]}` : `pages ${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`);
  return (
    <div className="flex flex-col gap-0.5 text-meta text-muted-foreground">
      <p>{scanSummary(scan)}</p>
      {scan.pending > 0 && (
        <p>
          {count(scan.pending, "scanned page")} not read yet.{" "}
          {canReread ? (
            <Link href={`/rfps/${encodeURIComponent(rfpId)}/package`} className="rounded-xs underline underline-offset-4 outline-none focus-visible:focus-ring">
              Read this file again on Files
            </Link>
          ) : (
            "A writer can read it again on Files."
          )}
        </p>
      )}
      {scan.doubtful_pages.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5">Which pages are doubtful</summary>
          <p className="mt-1 ml-4 max-w-measure">{pages(scan.doubtful_pages).replace(/^p/, "P")}: check their rows against the page.</p>
        </details>
      )}
      {scan.not_read.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5">{count(scan.not_read.length, "page")} could not be read</summary>
          <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5">
            {scan.not_read.map((n) => (
              <li key={n.page}>
                page {n.page} could not be read ({n.why});{" "}
                <Link href={`/rfps/${encodeURIComponent(rfpId)}/package`} className="rounded-xs underline underline-offset-4 outline-none focus-visible:focus-ring">
                  add a clearer copy
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * D-311. Words the reader still has a lost letter in, folded under the file's line like its scanned pages: each word
 * once with its page, and what a person does about them. No button and no hold on Confirm; Ask has no way to it by design.
 */
export function LostLetters({ lost }: { lost: NonNullable<FileReadView["lost_letters"]> }) {
  const n = lost.words.length + lost.more;
  return (
    <details className="group text-meta text-muted-foreground">
      <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5">
        {n === 1 ? "1 word has a letter Signet could not read" : `${n} words have letters Signet could not read`}
      </summary>
      <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5">
        {lost.words.map((w) => (
          <li key={w.word}>
            {w.page != null && <>page {w.page}: </>}
            <span className="text-foreground">{w.word}</span>
          </li>
        ))}
        {lost.more > 0 && <li>and {count(lost.more, "more word")}</li>}
      </ul>
      <p className="mt-1 ml-4 max-w-measure">Check these words against the page. In the rows, the missing letters show as {"\uFFFD"}.</p>
    </details>
  );
}

/**
 * A person's word that the list matches the RFP (rule 12: AI never confirms), given as the Triage
 * attestation is: a live button naming what it confirms, and whose name it records.
 */
function ConfirmList({ rfpId, file, confirm, actorName, quiet }: { rfpId: string; file: FileReadView; confirm: Confirm; actorName: string; quiet: string }) {
  const [pending, start] = useTransition();
  // A refusal holds while what it named still stands: once a type is chosen, the hint before the confirm comes back.
  const [refused, setError] = useState<{ message: string; open: number } | null>(null);
  const error = refused && refused.open === file.to_confirm ? refused.message : null;
  const router = useRouter();
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="button"
          size="sm"
          pending={pending}
          onClick={() =>
            start(async () => {
              setError(null);
              const fd = new FormData();
              fd.set("package_item_id", file.package_item_id);
              const r = await confirm(rfpId, fd);
              if (!r.ok) return setError({ message: r.message, open: file.to_confirm });
              toast(r.message);
              router.refresh();
            })
          }
        >
          Confirm {count(file.rows, "row")}
        </Button>
        {/* After an early press the refusal says what is missing, so the hint before it goes. */}
        {quiet && !error && <span className="text-meta text-muted-foreground">{quiet}</span>}
      </div>
      {/* D-376: whose name the confirm records, under its one primary. */}
      <RecordsAs actorName={actorName} className="text-meta" />
      {error && <FormError>{error}</FormError>}
    </div>
  );
}
