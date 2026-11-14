"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormError } from "@/components/tsi/form-error";
import { RecordsAs } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { actorName } from "@/lib/shell/people";
import { atStake, heldByGate, whoIsTold } from "@/lib/extract/dropped-words";
import { cn } from "@/lib/utils";

/** One row the buyer's new version dropped, as the preview lists it. */
export interface DroppedRowView {
  id: string;
  label: string;
  text: string;
  file: string;
  answer: string | null;
  approved: boolean;
  questions: number;
  gate: boolean;
}

type Act = (rfp_id: string, formData: FormData) => Promise<{ ok: boolean; message: string; batch?: string }>;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** What is on a row, in one short line: its answer, then its open expert questions, or the gate that holds it. */
function onRow(r: DroppedRowView): string {
  if (r.gate) return "Gate, stays";
  const parts = [r.answer ?? "No answer"];
  if (r.questions) parts.push(r.questions === 1 ? "expert question open" : `${r.questions} expert questions open`);
  return parts.join(", ");
}

/**
 * D-524 PR 2: Remove from the list. The questions that come only from files Signet no longer reads, listed with what is on
 * each (approved answers first), then removed in one act with their open expert questions. A row with a gate is listed and stays. The toast's Undo brings all of them back;
 * Put back on Requirements brings one back.
 */
export function TakeOffDropped({ rfpId, actorId, rows, act, undo }: { rfpId: string; actorId: string; rows: DroppedRowView[]; act: Act; undo: (rfp_id: string, batch: string) => Promise<{ ok: boolean; message: string }> }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const files = [...new Set(rows.map((r) => r.file))];
  // A row with a gate stays, as Remove keeps it: it is listed, and the act takes only the others.
  const going = rows.filter((r) => !r.gate);
  const stake = atStake(going);
  const told = whoIsTold(going);
  const held = heldByGate(rows);
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => (setError(null), setOpen(true))}>
        Remove from the list…
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{going.length ? `Remove ${plural(going.length, "question")} from the list` : "These questions stay on the list"}</DialogTitle>
            <DialogDescription>
              {rows.length === 1 ? "It comes" : "They come"} only from {files.map((f) => `“${f}”`).join(" and ")}, which Signet no longer reads.{stake && ` ${stake}`}{held && ` ${held}`}
            </DialogDescription>
          </DialogHeader>
          <ul className="grid max-h-72 grid-cols-[auto_minmax(0,1fr)] overflow-y-auto rounded-sm border border-border sm:grid-cols-[auto_minmax(0,1fr)_auto]" aria-label="Questions to take off">
            {rows.map((r) => (
              <li key={r.id} className="col-span-full grid grid-cols-subgrid gap-x-3 border-b border-border px-3 py-2 last:border-b-0">
                <span className="text-meta text-muted-foreground tabular-nums">{r.label}</span>
                <span className="truncate text-table" title={r.text}>{r.text}</span>
                <span className={cn("col-start-2 text-meta whitespace-nowrap sm:col-start-3", r.approved && !r.gate ? "text-foreground" : "text-muted-foreground")}>{onRow(r)}</span>
              </li>
            ))}
          </ul>
          {going.length > 0 && (
            <p className="text-meta text-muted-foreground">
              {told && `${told} `}The drafts and comments stay in the history. Put back on Requirements brings a question back with its draft.
            </p>
          )}
          {error && <FormError>{error}</FormError>}
          <DialogFooter className="sm:flex-wrap sm:items-center">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {going.length ? "Cancel" : "Close"}
            </Button>
            {/* Every row has a gate: Close is the only button, since an act never shows disabled (Design). */}
            {going.length > 0 && (
              <Button
                type="button"
                pending={pending}
                className="max-sm:order-last"
                onClick={() => {
                  if (pending) return;
                  const fd = new FormData();
                  for (const r of going) fd.append("requirement_id", r.id);
                  setError(null);
                  start(async () => {
                    const r = await act(rfpId, fd);
                    if (!r.ok) return setError(r.message);
                    setOpen(false);
                    const batch = r.batch;
                    toast(r.message, batch ? { action: { label: "Undo", onClick: () => void undo(rfpId, batch).then((u) => (toast(u.message), router.refresh())) } } : undefined);
                    router.refresh();
                  });
                }}
              >
                Remove {going.length} from the list
              </Button>
            )}
            {going.length > 0 && <RecordsAs actorName={actorName(actorId)} className="basis-full text-meta sm:order-last sm:text-right" />}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
