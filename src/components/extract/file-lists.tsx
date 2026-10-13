"use client";

import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { useZone } from "@/components/shell/zone";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { FileReadView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { formatDateTime } from "@/lib/rfp/dates";

type Confirm = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/**
 * Parsing step 3 (D-196). One line per file the requirements come from, above the list: how many
 * rows, whether the file was read whole, the rows whose kind waits on a person, and who confirmed
 * the list. Replaces step 2's status line. A list that can't be confirmed yet says what comes
 * first rather than showing a button that does nothing (IX-05).
 */
export function FileLists({
  rfpId,
  reads,
  confirm,
  canReread,
  checking,
  onCheck,
  gated,
}: {
  rfpId: string;
  reads: FileReadView[];
  /** Left out for a viewer. */
  confirm?: Confirm;
  canReread: boolean;
  /** The list shows only the rows the two reads differ on. */
  checking: boolean;
  onCheck: () => void;
  /** Draft waits on confirmed lists on this RFP (D-196). */
  gated: boolean;
}) {
  const zone = useZone();
  if (!reads.length) return null;
  return (
    <ul aria-label="Requirements by file" className="mt-1 flex flex-col gap-1.5 text-table">
      {reads.map((r) => {
        const unread = r.passages - r.accounted;
        const coverage = r.complete ? "read whole" : r.message ? r.message : unread ? `${unread.toLocaleString()} of ${count(r.passages, "passage")} not read yet` : "not read whole";
        const waiting = !r.complete ? (canReread ? "Read the RFP again to finish reading it, then confirm." : "It can be confirmed once it is read whole.") : r.to_confirm > 0 ? `Settle the kind of ${count(r.to_confirm, "row")} first.` : null;
        return (
          <li key={r.package_item_id} className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 font-semibold break-words">{r.name}</span>
              <span className="text-muted-foreground tabular-nums">{count(r.rows, "row")}</span>
              <span className={r.complete ? "text-muted-foreground" : "text-attention"}>· {coverage}</span>
              {r.read_once > 0 && <span className="text-attention">· {count(r.read_once, "row")} read once, not checked by the second read</span>}
              {(r.to_confirm > 0 || checking) && (
                <button
                  type="button"
                  aria-pressed={checking}
                  onClick={onCheck}
                  className="rounded-xs font-semibold text-gov-unverified underline decoration-dotted underline-offset-4 outline-none focus-visible:focus-ring"
                >
                  {checking ? "Show every row" : `${r.to_confirm} to confirm kind`}
                </button>
              )}
              <span className="ml-auto flex items-center gap-2">
                {r.confirmed ? (
                  <span className="flex items-center gap-1 text-gov-supports">
                    <Check aria-hidden className="size-3.5" />
                    Confirmed by {r.confirmed.by} · {formatDateTime(r.confirmed.at, zone)}
                  </span>
                ) : confirm && !waiting ? (
                  <ConfirmList rfpId={rfpId} file={r} confirm={confirm} />
                ) : null}
              </span>
            </div>
            {!r.confirmed && (
              <p className="text-meta text-muted-foreground">
                {r.earlier ? `Read again since ${r.earlier.by} confirmed it on ${formatDateTime(r.earlier.at, zone)}. ` : ""}
                {waiting ?? (confirm ? "Check the rows against the RFP's pages, then confirm." : "Not confirmed yet.")}
                {gated ? " Draft starts once the list is confirmed." : ""}
              </p>
            )}
            {r.unaccounted.length > 0 && <Passages summary={`${count(r.unaccounted.length + r.more_unread, "passage")} not read yet`} items={r.unaccounted} more={r.more_unread} />}
            {r.furniture.length > 0 && <Passages summary={`${count(r.furniture.length + r.more_furniture, "passage")} read as page furniture, not listed`} items={r.furniture} more={r.more_furniture} />}
          </li>
        );
      })}
    </ul>
  );
}

/** Passages left out of the list, folded, so none leaves it unseen (overnight review, #576). */
function Passages({ summary, items, more }: { summary: string; items: FileReadView["furniture"]; more: number }) {
  return (
    <details className="group text-meta text-muted-foreground">
      <summary className="cursor-pointer rounded-xs outline-none marker:text-tertiary focus-visible:focus-ring">{summary}</summary>
      <ul className="mt-1 ml-4 flex max-w-measure flex-col gap-0.5">
        {items.map((p, i) => (
          <li key={i}>
            <span className="text-tertiary">{p.where}:</span> {p.text}
          </li>
        ))}
        {more > 0 && <li className="text-tertiary">and {more.toLocaleString()} more</li>}
      </ul>
    </details>
  );
}

/** A person's word that the list matches the RFP (rule 12: AI never confirms). Asked once, named in the dialog. */
function ConfirmList({ rfpId, file, confirm }: { rfpId: string; file: FileReadView; confirm: Confirm }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
      >
        Confirm this list
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm the list for {file.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              You checked its {count(file.rows, "row")} against the RFP&rsquo;s pages. Your name and the time go on the list. If the file is read again, the list asks for a fresh confirm; corrections made after this don&rsquo;t.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error && <FormError>{error}</FormError>}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button
              pending={pending}
              onClick={() =>
                start(async () => {
                  const fd = new FormData();
                  fd.set("package_item_id", file.package_item_id);
                  const r = await confirm(rfpId, fd);
                  if (!r.ok) return setError(r.message);
                  toast(r.message);
                  setOpen(false);
                  router.refresh();
                })
              }
            >
              Confirm this list
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
