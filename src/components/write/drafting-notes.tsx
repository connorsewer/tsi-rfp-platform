"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { FIELD_LABEL, HELP } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { count } from "@/lib/format/count";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE } from "@/components/tsi/text-link";

type Act = { ok: boolean; message: string };

export interface DraftingNotesView {
  notes: string;
  /** Drafted answers the notes would be applied to. */
  targets: number;
  approved: number;
  /** Changes still waiting on this RFP, from any source. */
  waiting: number;
  running: boolean;
  /** The consistency pass: answers it may edit, whether it is reading now. */
  consistency: { editable: number; running: boolean };
}

const LINK = LINK_ALONE;

/**
 * D-178. The whole-RFP line under the answer list: the drafting notes' first words,
 * "Make answers agree" (the consistency pass), and how many proposed changes wait. The sheet saves
 * the notes, and "Apply" brings the drafted answers in line; every change waits on Proposed changes.
 */
export function DraftingNotes({
  rfpId,
  view,
  costEach,
  maxChars,
  save,
  apply,
  checkConsistency,
  quiet = false,
}: {
  /** D-5: with no notes and nothing to apply, check or review, the line is not drawn; the Document's brief opens the sheet. */
  quiet?: boolean;
  rfpId: string;
  view: DraftingNotesView;
  /** What one revision costs, when the price is known. */
  costEach: number | null;
  maxChars: number;
  save: (rfp_id: string, fd: FormData) => Promise<Act>;
  apply: (rfp_id: string) => Promise<Act>;
  checkConsistency: (rfp_id: string) => Promise<Act>;
}) {
  // The Document's brief links here with ?notes=open to edit them.
  const [open, setOpen] = useState(useSearchParams().get("notes") === "open");
  const [text, setText] = useState(view.notes);
  const [pending, start] = useTransition();
  const [applying, startApply] = useTransition();
  const [checking, startCheck] = useTransition();
  const router = useRouter();
  const ids = useId();
  const dirty = text.trim() !== view.notes.trim();
  const run = (fn: () => Promise<Act>, then?: () => void) => (go: typeof start) =>
    go(async () => {
      const r = await fn();
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      then?.();
      router.refresh();
    });
  const cost = costEach !== null && view.targets ? ` · about $${(costEach * view.targets).toFixed(2)}` : "";
  const firstLine = view.notes.split("\n")[0];

  const idle = quiet && !view.notes && !view.waiting && !view.running && !view.consistency.running && view.consistency.editable <= 1;
  return (
    <>
      {!idle && <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-meta text-tertiary">
        {view.notes ? (
          <span className="min-w-0 truncate">Notes: {firstLine}</span>
        ) : (
          <span>No drafting notes</span>
        )}
        <button type="button" className={LINK} onClick={() => setOpen(true)}>
          {view.notes ? "Edit" : "Add"}
        </button>
        {view.consistency.running || view.running ? (
          <span className="inline-flex items-center gap-1">
            <Spinner className="size-3" /> {view.running ? "Applying the notes" : "Reading for consistency"}
          </span>
        ) : (
          view.consistency.editable > 1 && (
            <Tip text={"Reads every drafted answer together and proposes the edits that make them agree"}><button type="button" className={LINK} disabled={checking} onClick={() => run(() => checkConsistency(rfpId))(startCheck)}>
              Make answers agree
            </button></Tip>
          )
        )}
        {view.waiting > 0 && (
          <Link href={`/rfps/${rfpId}/drafting/changes`} className={LINK}>
            Review {count(view.waiting, "change")}
          </Link>
        )}
      </p>}
      <Sheet
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setText(view.notes);
        }}
      >
        <SheetContent side="right" className="gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b border-border px-5 py-4">
            <SheetTitle>Drafting notes</SheetTitle>
            <SheetDescription className="text-table">How every answer on this RFP should read. New drafts and revisions follow them.</SheetDescription>
          </SheetHeader>
          <form
            className="flex flex-col gap-3 px-5 py-4"
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData();
              fd.set("notes", text);
              run(() => save(rfpId, fd))(start);
            }}
          >
            <label htmlFor={`${ids}-notes`} className={FIELD_LABEL}>
              Notes
            </label>
            <Textarea
              id={`${ids}-notes`}
              rows={8}
              maxLength={maxChars}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={"Say DebtNext, never TSI.\nKeep answers under 150 words.\nLead with the client's portfolio size."}
            />
            <p className={HELP}>Voice, terms to use or avoid, what to stress. The drafter never cites them or states them as fact.</p>
            <div>
              <Button type="submit" size="sm" disabled={!dirty} pending={pending}>
                Save notes
              </Button>
            </div>
          </form>
          {view.notes && (
            <section aria-labelledby={`${ids}-apply`} className="flex flex-col gap-2 border-t border-border px-5 py-4">
              <h3 id={`${ids}-apply`} className="text-table font-semibold">
                Answers already drafted
              </h3>
              <p className={HELP}>
                Each drafted answer is rewritten to follow the notes, and every change waits for you to read, edit and accept.
                {view.approved > 0 && ` ${count(view.approved, "approved answer")} ${view.approved === 1 ? "stays" : "stay"} as ${view.approved === 1 ? "it is" : "they are"}; send one back to bring it in line.`}
              </p>
              <div>
                <Button type="button" size="sm" variant="outline" disabled={dirty || view.running || view.targets === 0} pending={applying} onClick={() => run(() => apply(rfpId), () => setOpen(false))(startApply)}>
                  {view.targets ? `Apply to ${count(view.targets, "answer")}${cost}` : "No answers to apply them to"}
                </Button>
              </div>
              {dirty && <p className={HELP}>Save the notes first.</p>}
            </section>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
