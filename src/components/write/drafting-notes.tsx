"use client";

import Link from "@/components/ui/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { FIELD_LABEL, HELP } from "@/components/tsi/human-act";
import { Button } from "@/components/ui/button";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { count } from "@/lib/format/count";
import { Tip } from "@/components/tsi/tip";
import { LINK_ALONE } from "@/components/tsi/text-link";
import { DRAFTING_SPEED, type DraftingSpeed } from "@/lib/domain/enums";
import { SPEED_MEANS, SPEED_WORDS } from "@/lib/draft/speed-words";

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
  /** D-515. How fully new drafts answer, and the deal owner's name when their setting chose it. */
  speed: { speed: DraftingSpeed; owner: string | null };
  /** D-515. Apply also brings drafted answers to this speed. */
  speedToApply: DraftingSpeed | null;
}

const LINK = LINK_ALONE;

/**
 * D-515: the line opens with how fully new drafts answer (Standard or Full), and the sheet sets it.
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
  setSpeed,
  quiet = false,
}: {
  /** D-5: with no notes and nothing to apply, check or review, the line hides; at Full it shows only the speed and Change (D-515). */
  quiet?: boolean;
  rfpId: string;
  view: DraftingNotesView;
  /** What one revision costs, when the price is known. */
  costEach: number | null;
  maxChars: number;
  save: (rfp_id: string, fd: FormData) => Promise<Act>;
  apply: (rfp_id: string) => Promise<Act>;
  checkConsistency: (rfp_id: string) => Promise<Act>;
  setSpeed: (rfp_id: string, speed: DraftingSpeed) => Promise<Act>;
}) {
  // The Document's brief links here with ?notes=open to edit them.
  const [open, setOpen] = useState(useSearchParams().get("notes") === "open");
  const [text, setText] = useState(view.notes);
  const [pending, start] = useTransition();
  const [applying, startApply] = useTransition();
  const [checking, startCheck] = useTransition();
  const [speeding, startSpeed] = useTransition();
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
  // D-515: Standard is what everyone expects, so the line names the speed only at Full.
  const full = view.speed.speed === "full";
  const speedLine = `${SPEED_WORDS[view.speed.speed]} answers${view.speed.owner ? `, from ${view.speed.owner}'s setting` : ""}`;
  const applies = !!view.notes || !!view.speedToApply;
  return (
    <>
      {(full || !idle) && <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-meta text-tertiary">
        {full && <span>{speedLine}</span>}
        {idle ? (
          <button type="button" className={LINK} onClick={() => setOpen(true)}>
            Change
          </button>
        ) : (
          <>
        {full && <span aria-hidden>·</span>}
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
          </>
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
          <section aria-labelledby={`${ids}-speed`} className="flex flex-col gap-2 border-b border-border px-5 py-4">
            <h3 id={`${ids}-speed`} className={FIELD_LABEL}>
              Answers
            </h3>
            <RadioGroup
              aria-labelledby={`${ids}-speed`}
              disabled={speeding}
              value={view.speed.speed}
              onValueChange={(v) => run(() => setSpeed(rfpId, v as DraftingSpeed))(startSpeed)}
              className="grid w-full grid-cols-2 overflow-hidden rounded-md border border-border"
            >
              {DRAFTING_SPEED.map((d) => (
                <Radio.Root
                  key={d}
                  value={d}
                  className="flex min-h-10 items-center justify-center border-r border-border bg-surface text-body outline-none transition-colors duration-(--dur-1) last:border-r-0 hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 data-checked:bg-surface-selected data-checked:font-semibold data-checked:text-foreground pointer-coarse:min-h-11"
                >
                  {SPEED_WORDS[d]}
                </Radio.Root>
              ))}
            </RadioGroup>
            <p className={HELP}>
              {SPEED_MEANS[view.speed.speed]}
              {view.speed.owner && ` Set by ${view.speed.owner}'s setting on People.`}
            </p>
          </section>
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
          {applies && (
            <section aria-labelledby={`${ids}-apply`} className="flex flex-col gap-2 border-t border-border px-5 py-4">
              <h3 id={`${ids}-apply`} className="text-table font-semibold">
                Answers already drafted
              </h3>
              <p className={HELP}>
                Each drafted answer is rewritten to follow {view.notes && view.speedToApply ? `the notes and ${SPEED_WORDS[view.speedToApply]} answers` : view.notes ? "the notes" : `${SPEED_WORDS[view.speedToApply!]} answers`}, and every change waits for you to read, edit and accept.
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
