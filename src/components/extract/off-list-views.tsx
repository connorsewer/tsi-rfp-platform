"use client";

import { ListChecks, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/tsi/form-error";
import { EmptyState } from "@/components/tsi/empty-state";
import { useZone } from "@/components/shell/zone";
import type { GateActionResult } from "@/app/rfps/[rfp_id]/requirements/actions";
import type { FileReadView } from "@/lib/extract/requirements-view";
import type { RemovedRowView } from "@/lib/extract/removed-rows";
import { count } from "@/lib/format/count";
import { formatDeadlineTime } from "@/lib/rfp/dates";
import { firstWords } from "./file-lists";

type PutBack = (rfp_id: string, requirement_id: string) => Promise<GateActionResult>;
type AddPassage = (rfp_id: string, formData: FormData) => Promise<GateActionResult>;

/** D-376: what the two views off the list count, for the view switch. */
export const removedCount = (removed: RemovedRowView[]) => removed.length;
export const leftOffCount = (reads: FileReadView[]) => reads.reduce((n, r) => n + r.unaccounted.length + r.more_unread + r.furniture.length + r.more_furniture, 0);

/** Find's words, each somewhere in the text. */
const found = (q: string, text: string) => q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => text.toLowerCase().includes(w));

const FRAME = "min-h-0 flex-1 overflow-auto border-t border-border";
const GROUP = "px-4 pt-4 pb-1 text-meta font-semibold text-muted-foreground @xl:px-7";
const ROW = "flex flex-col gap-x-4 gap-y-0.5 border-b border-border px-4 py-2 text-table sm:flex-row sm:items-baseline sm:justify-between @xl:px-7";

/**
 * D-376 (was D-352's fold under each file). The Removed rows view: every row someone removed, under its file, with
 * who removed it and when, and Put back for a writer. Rows typed by hand come last. A row joined into another is not
 * here: that join is undone on the row it went into.
 */
export function RemovedRows({ rfpId, reads, removed: all, putBack, q = "" }: { rfpId: string; reads: FileReadView[]; removed: RemovedRowView[]; putBack?: PutBack; q?: string }) {
  const zone = useZone();
  const removed = all.filter((x) => found(q, x.text));
  if (!removed.length)
    return (
      <div className={FRAME}>
        <EmptyState icon={Undo2} className="px-4 @xl:px-7" title={q.trim() ? "No removed row has these words." : "No rows were removed"} />
      </div>
    );
  const files = new Map(reads.map((r) => [r.package_item_id, r.name] as const));
  const groups = new Map<string, RemovedRowView[]>();
  for (const x of removed) {
    const name = x.file && files.has(x.file) ? files.get(x.file)! : x.file ? "Other rows" : "Rows added by hand";
    groups.set(name, [...(groups.get(name) ?? []), x]);
  }
  return (
    <div className={FRAME}>
      {[...groups].map(([name, rows]) => (
        <section key={name} aria-label={name}>
          <h2 className={GROUP}>{name}</h2>
          <ul>
            {rows.map((x) => (
              <li key={x.id} className={ROW}>
                <span className="flex min-w-0 flex-col">
                  <span className="text-pretty">{x.text}</span>
                  <span className="text-meta text-tertiary">
                    {x.was} · {x.reason ?? `removed by ${x.by}`}, {formatDeadlineTime(x.at, null, null, zone)}
                  </span>
                </span>
                {putBack && <PutBackRow rfpId={rfpId} row={x} putBack={putBack} />}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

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
      className="h-auto shrink-0 self-start px-0 align-baseline pointer-coarse:flex pointer-coarse:min-h-11"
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
 * D-376 (was D-349's folds under each file). The Left off the list view: under each file, the passages no read gave a
 * kind (Read the RFP again reads them), then the ones the read took for page numbers or headers. D-349: a writer puts
 * one of those on the list as a boilerplate row where it reads in the file.
 */
export function LeftOffList({ rfpId, reads: all, addPassage, q = "" }: { rfpId: string; reads: FileReadView[]; addPassage?: AddPassage; q?: string }) {
  // Find narrows the passages shown; "and N more" still counts what the page was not sent.
  const reads = all.map((r) => ({ ...r, unaccounted: r.unaccounted.filter((p) => found(q, p.text)), furniture: r.furniture.filter((p) => found(q, p.text)) }));
  const files = reads.filter((r) => r.unaccounted.length + r.furniture.length > 0);
  if (!files.length)
    return (
      <div className={FRAME}>
        <EmptyState icon={ListChecks} className="px-4 @xl:px-7" title={q.trim() ? "No passage left off the list has these words." : "Every passage of the RFP's files is on the list."} />
      </div>
    );
  const add = addPassage && ((id: string) => addPassage(rfpId, passageForm(id)));
  return (
    <div className={FRAME}>
      {files.map((r) => (
        <section key={r.package_item_id} aria-label={r.name}>
          {r.unaccounted.length > 0 && (
            <>
              <h2 className={GROUP}>
                {r.name} · {count(r.unaccounted.length + r.more_unread, "passage")} not read yet
              </h2>
              <Passages items={r.unaccounted} more={r.more_unread} />
            </>
          )}
          {r.furniture.length > 0 && (
            <>
              <h2 className={GROUP}>
                {r.name} · {count(r.furniture.length + r.more_furniture, "page number or header", "page numbers or headers")}
              </h2>
              <Passages items={r.furniture} more={r.more_furniture} add={add} />
            </>
          )}
        </section>
      ))}
    </div>
  );
}

const passageForm = (id: string) => {
  const fd = new FormData();
  fd.set("passage_id", id);
  return fd;
};

function Passages({ items, more, add }: { items: Array<{ passage_id?: string; where: string; text: string }>; more: number; add?: (passage_id: string) => Promise<GateActionResult> }) {
  return (
    <ul>
      {items.map((p, i) => (
        <li key={p.passage_id ?? i} className={ROW}>
          <span className="min-w-0 text-pretty">
            <span className="text-tertiary">{p.where}:</span> {p.text}
          </span>
          {add && p.passage_id && <AddAsRow id={p.passage_id} add={add} />}
        </li>
      ))}
      {more > 0 && <li className="px-4 py-2 text-meta text-tertiary @xl:px-7">and {more.toLocaleString()} more</li>}
    </ul>
  );
}

/** D-349: one passage put on the list; the row it makes holds it, so the passage leaves this list on refresh. */
function AddAsRow({ id, add }: { id: string; add: (passage_id: string) => Promise<GateActionResult> }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <span className="flex shrink-0 flex-col">
      <Button
        type="button"
        variant="link"
        size="xs"
        pending={pending}
        className="h-auto self-start px-0 align-baseline pointer-coarse:flex pointer-coarse:min-h-11"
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
    </span>
  );
}
