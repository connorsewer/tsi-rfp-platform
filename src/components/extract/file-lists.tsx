"use client";

import { Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { Recorder } from "@/components/shell/signed-in";
import { useZone } from "@/components/shell/zone";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { FileReadView } from "@/lib/extract/requirements-view";
import { count } from "@/lib/format/count";
import { formatDeadlineTime } from "@/lib/rfp/dates";

type Confirm = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/**
 * Parsing step 3 (D-196). One line per file the requirements come from, above the list: how many
 * rows, whether the file was read whole, the rows whose kind waits on a person, and who confirmed
 * the list. Replaces step 2's status line. A writer's confirm button is always live; a list that
 * can't be confirmed yet says what comes first beside it, and refuses if pressed (interaction.md).
 */
export function FileLists({
  rfpId,
  reads,
  confirm,
  actorName,
  canReread,
  checking,
  onCheck,
  gated,
}: {
  rfpId: string;
  reads: FileReadView[];
  /** Left out for a viewer. */
  confirm?: Confirm;
  /** Who a confirm records as, until the signed-in name is known. */
  actorName: string;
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
    <ul aria-label="Requirements by file" className="mt-1 flex flex-col gap-2.5 text-table">
      {reads.map((r) => {
        const unread = r.passages - r.accounted;
        const coverage = r.complete ? "read whole" : r.message ? r.message : unread ? `${unread.toLocaleString()} of ${count(r.passages, "passage")} not read yet` : "not read whole";
        // What comes before a confirm. Rows read once keep a read from being whole, so they can't be confirmed away.
        const first = !r.complete ? (canReread ? "Read the RFP again to finish reading it, then confirm." : "It can be confirmed once it is read whole.") : r.to_confirm > 0 ? `Confirm the ${count(r.to_confirm, "kind")} first.` : null;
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
            </div>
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
      <span className="text-meta text-muted-foreground">
        Records as <b className="font-semibold text-foreground"><Recorder fallback={actorName} /></b>
      </span>
      <span className="text-meta text-muted-foreground">{quiet}</span>
      {error && <FormError className="basis-full">{error}</FormError>}
    </div>
  );
}
