"use client";

import { RecordsAs } from "@/components/tsi/human-act";
import { Check } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { useZone } from "@/components/shell/zone";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { FileReadView } from "@/lib/extract/requirements-view";
import type { RemovedRowView } from "@/lib/extract/removed-rows";
import { count } from "@/lib/format/count";
import { scanSummary } from "@/lib/ingest/passages/scan-bands";
import { formatDeadlineTime } from "@/lib/rfp/dates";

type Confirm = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;
type PutBack = (rfp_id: string, requirement_id: string) => Promise<GateActionResult>;

/**
 * D-196. One line per file the requirements come from, above the list: how many
 * rows, whether the file was read whole, the rows whose kind waits on a person, and who confirmed
 * the list. A writer's confirm button is always live; a list that
 * can't be confirmed yet says what comes first beside it, and refuses if pressed (interaction.md).
 */
export function FileLists({
  rfpId,
  reads,
  confirm,
  addPassage,
  actorName,
  canReread,
  checking,
  onCheck,
  only,
  onEveryFile,
  gated,
  removed = [],
  putBack,
}: {
  rfpId: string;
  reads: FileReadView[];
  /** Left out for a viewer. */
  confirm?: Confirm;
  /** D-349: a passage left off the list put on it as a boilerplate row; left out for a viewer. */
  addPassage?: Confirm;
  /** Who a confirm records as, until the signed-in name is known. */
  actorName: string;
  canReread: boolean;
  /** The list shows only one file's rows the two reads differ on ("differ"), or its scanned rows whose words wait on a check ("words"). No file: every file's. */
  checking: { mode: "differ" | "words"; file: string | null } | null;
  onCheck: (mode: "differ" | "words", file: string) => void;
  /** The one file the list is narrowed to, and the way back to every file's rows. */
  only: string | null;
  onEveryFile: () => void;
  /** Draft waits on confirmed lists on this RFP (D-196). */
  gated: boolean;
  /** D-352: rows someone removed, each under its file; rows typed by hand last. */
  removed?: RemovedRowView[];
  /** Left out for a viewer, who sees the removed rows but cannot put one back. */
  putBack?: PutBack;
}) {
  const zone = useZone();
  if (!reads.length) return null;
  const files = new Set(reads.map((r) => r.package_item_id));
  const byHand = removed.filter((x) => !x.file || !files.has(x.file));
  return (
    <ul aria-label="Requirements by file" className="mt-1 flex flex-col gap-2.5 text-table">
      {reads.map((r) => {
        const unread = r.passages - r.accounted;
        // What the list shows for this file: its "to confirm" turns into the way back to all of its rows.
        const mine = checking && (checking.file ?? r.package_item_id) === r.package_item_id ? checking.mode : null;
        const coverage = r.complete ? "read whole" : r.message ? r.message : unread ? `${unread.toLocaleString()} of ${count(r.passages, "passage")} not read yet` : "not read whole";
        // What comes before a confirm. Rows read once keep a read from being whole, so they can't be confirmed away.
        const first = !r.complete ? (canReread ? "Read the RFP again to finish reading it, then confirm." : "It can be confirmed once it is read whole.") : r.to_confirm > 0 ? `Confirm the ${count(r.to_confirm, "type")} first.` : r.scan && r.scan.words_open > 0 ? `Check the words of ${count(r.scan.words_open, "row")} first.` : null;
        const quiet = [
          r.earlier ? `Read again since ${r.earlier.by} confirmed it on ${formatDeadlineTime(r.earlier.at, null, null, zone)}.` : "",
          confirm ? (first ?? "Check the rows against the RFP's pages, then confirm.") : "Not confirmed yet. Only writers confirm the list.",
          gated ? "Drafting from this file waits on the confirm." : "",
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <li key={r.package_item_id} className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="max-w-full min-w-0 truncate font-semibold">{r.name}</span>
              <span className="text-muted-foreground tabular-nums">{count(r.rows, "row")}</span>
              <span className={r.complete ? "text-muted-foreground" : "text-attention"}>· {coverage}</span>
              {r.read_once > 0 && <span className="text-attention">· {count(r.read_once, "row")} read once, not checked by the second read</span>}
              {(r.to_confirm > 0 || mine === "differ") && (
                <button
                  type="button"
                  aria-pressed={mine === "differ"}
                  onClick={() => onCheck("differ", r.package_item_id)}
                  className="rounded-xs font-semibold text-gov-unverified underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring"
                >
                  {mine === "differ" ? "Show every row" : `${r.to_confirm} to confirm type`}
                </button>
              )}
              {r.scan && (r.scan.words_open > 0 || mine === "words") && (
                <button
                  type="button"
                  aria-pressed={mine === "words"}
                  onClick={() => onCheck("words", r.package_item_id)}
                  className="rounded-xs font-semibold text-gov-unverified underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring"
                >
                  {mine === "words" ? "Show every row" : `${r.scan.words_open} to confirm words`}
                </button>
              )}
              {only === r.package_item_id && !mine && (
                <button type="button" onClick={onEveryFile} className="rounded-xs font-semibold underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring">
                  Show every file
                </button>
              )}
            </div>
            {r.scan && <ScanLine rfpId={rfpId} scan={r.scan} canReread={canReread} />}
            {r.lost_letters && <LostLetters lost={r.lost_letters} />}
            {r.confirmed ? (
              // A person's mark reads neutral, never green.
              <p className="flex items-center gap-1 text-meta">
                <Check aria-hidden className="size-3.5 shrink-0" />
                Confirmed by {r.confirmed.by} · {formatDeadlineTime(r.confirmed.at, null, null, zone)}
              </p>
            ) : confirm ? (
              <ConfirmList rfpId={rfpId} file={r} confirm={confirm} actorName={actorName} quiet={quiet} />
            ) : (
              <p className="text-meta text-muted-foreground">{quiet}</p>
            )}
            {r.unaccounted.length > 0 && <Passages summary={`${count(r.unaccounted.length + r.more_unread, "passage")} not read yet`} items={r.unaccounted} more={r.more_unread} />}
            {r.furniture.length > 0 && <Passages summary={r.furniture.length + r.more_furniture === 1 ? "1 passage is a page number or header, not listed" : `${count(r.furniture.length + r.more_furniture, "passage")} are page numbers or headers, not listed`} items={r.furniture} more={r.more_furniture} add={addPassage && ((id) => addPassage(rfpId, passageForm(id)))} />}
            <Removed rfpId={rfpId} rows={removed.filter((x) => x.file === r.package_item_id)} putBack={putBack} />
          </li>
        );
      })}
      {byHand.length > 0 && (
        <li className="flex min-w-0 flex-col gap-1">
          {/* A row whose file is not read now (a file taken off Files) goes here too, so the heading says so. */}
          <span className="font-semibold">{byHand.every((x) => !x.file) ? "Rows added by hand" : "Other rows"}</span>
          <Removed rfpId={rfpId} rows={byHand} putBack={putBack} />
        </li>
      )}
    </ul>
  );
}

/**
 * D-352 (Joana, State of Minnesota). The rows someone removed from a file's list, folded like the passages
 * above them, each with who removed it and when, and a way back for a writer. A row joined into another is
 * not here: that join is undone on the row it went into.
 */
function Removed({ rfpId, rows, putBack }: { rfpId: string; rows: RemovedRowView[]; putBack?: PutBack }) {
  const zone = useZone();
  if (!rows.length) return null;
  return (
    <details className="group text-meta text-muted-foreground">
      <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5">{rows.length === 1 ? "1 row was removed" : `${count(rows.length, "row")} were removed`}</summary>
      <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-2">
        {rows.map((x) => (
          <li key={x.id} className="flex flex-col gap-x-4 gap-y-0.5 sm:flex-row sm:items-baseline sm:justify-between">
            <span className="flex min-w-0 flex-col">
              <span className="text-pretty text-foreground">{x.text}</span>
              <span className="text-tertiary">
                {x.was} · removed by {x.by}, {formatDeadlineTime(x.at, null, null, zone)}
              </span>
            </span>
            {putBack && <PutBackRow rfpId={rfpId} row={x} putBack={putBack} />}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** D-352: a removed row named by its first words, in its Put back name and the Remove toast. */
export const firstWords = (text: string) => (text.length > 40 ? `${text.slice(0, 40).replace(/\s+\S*$/, "")}…` : text);

function PutBackRow({ rfpId, row, putBack }: { rfpId: string; row: RemovedRowView; putBack: PutBack }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      type="button"
      variant="link"
      size="xs"
      pending={pending}
      aria-label={`Put back: ${firstWords(row.text)}`}
      className="h-auto self-start px-0 align-baseline pointer-coarse:flex pointer-coarse:min-h-11"
      onClick={() =>
        start(async () => {
          const r = await putBack(rfpId, row.id);
          if (!r.ok) return void toast.error(r.message);
          toast(r.message);
          router.refresh();
        })
      }
    >
      Put back
    </Button>
  );
}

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

const passageForm = (id: string) => {
  const fd = new FormData();
  fd.set("passage_id", id);
  return fd;
};

/**
 * Passages left out of the list, folded, so none leaves it unseen. D-349: a writer puts one the read
 * took for a page number or header on the list, as a boilerplate row where it reads in the file.
 */
function Passages({ summary, items, more, add }: { summary: string; items: Array<{ passage_id?: string; where: string; text: string }>; more: number; add?: (passage_id: string) => Promise<GateActionResult> }) {
  return (
    <details className="group text-meta text-muted-foreground">
      <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:py-2.5">{summary}</summary>
      <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5">
        {items.map((p, i) => (
          <li key={p.passage_id ?? i}>
            <span className="text-tertiary">{p.where}:</span> {p.text}
            {add && p.passage_id && <AddAsRow id={p.passage_id} add={add} />}
          </li>
        ))}
        {more > 0 && <li className="text-tertiary">and {more.toLocaleString()} more</li>}
      </ul>
    </details>
  );
}

/** D-349: one passage put on the list; the row it makes holds it, so the passage leaves this list on refresh. */
function AddAsRow({ id, add }: { id: string; add: (passage_id: string) => Promise<GateActionResult> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <>
      {" "}
      <Button
        type="button"
        variant="link"
        size="xs"
        pending={pending}
        // On touch it takes its own 44 px line under the passage (HIT_Y); with a mouse it sits in the line.
        className="h-auto px-0 align-baseline pointer-coarse:flex pointer-coarse:min-h-11"
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await add(id);
            if (!r.ok) return setError(r.message);
            toast(r.message);
            router.refresh();
          })
        }
      >
        Add as a row
      </Button>
      {error && <FormError>{error}</FormError>}
    </>
  );
}

/**
 * A person's word that the list matches the RFP (rule 12: AI never confirms), given as the Triage
 * attestation is: a live button naming what it confirms, and whose name it records.
 */
function ConfirmList({ rfpId, file, confirm, actorName, quiet }: { rfpId: string; file: FileReadView; confirm: Confirm; actorName: string; quiet: string }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        pending={pending}
        onClick={() =>
          start(async () => {
            setError(null);
            const fd = new FormData();
            fd.set("package_item_id", file.package_item_id);
            const r = await confirm(rfpId, fd);
            if (!r.ok) return setError(r.message);
            toast(r.message);
            router.refresh();
          })
        }
      >
        Confirm {count(file.rows, "row")}
      </Button>
      <RecordsAs actorName={actorName} className="text-meta" />
      <span className="text-meta text-muted-foreground">{quiet}</span>
      {error && <FormError className="basis-full">{error}</FormError>}
    </div>
  );
}
