"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { LINK_ALONE } from "@/components/tsi/text-link";
import type { Boxes } from "@/lib/write/checkbox-options";
import { cn } from "@/lib/utils";

type Said = { ok: boolean; message: string };
type Mark = (rfpId: string, requirementId: string, options: string[]) => Promise<Said>;

/** Options this long or longer stack one to a line, so a row of them doesn't read as one sentence. */
const LONG = 40;

/**
 * D-333. On a Checkbox question, the boxes TSI marks: chosen only here, as real checkboxes, and saved
 * at once with an Undo. The boxes in the question's own words are display only. A viewer reads the
 * marks as words. A mark whose box has left the question's words stays until someone clears it.
 */
export function QuestionBoxes({ rfpId, requirementId, boxes, canWrite, mark }: { rfpId: string; requirementId: string; boxes: Boxes; canWrite: boolean; mark: Mark }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // The marks as pressed, ahead of the page's next read.
  const [marked, setMarked] = useState(boxes.marked);
  const legend = useId();
  if (!boxes.options.length && !boxes.gone.length) return null;

  const save = (next: string[], said: string, before: string[]) =>
    start(async () => {
      const keep = [...next, ...boxes.gone];
      setMarked(next);
      const r = await mark(rfpId, requirementId, keep);
      if (!r.ok) {
        setMarked(before);
        toast.error(r.message);
        return;
      }
      toast(said, {
        action: {
          label: "Undo",
          onClick: () =>
            void mark(rfpId, requirementId, [...before, ...boxes.gone]).then((u) => {
              if (!u.ok) return void toast.error(u.message);
              setMarked(before);
              router.refresh();
            }),
        },
      });
      router.refresh();
    });

  const toggle = (option: string, on: boolean) => {
    const before = marked;
    const next = boxes.options.filter((o) => (o === option ? on : before.includes(o)));
    save(next, on ? `Marked “${option}”` : `Unmarked “${option}”`, before);
  };

  const clearGone = () =>
    !pending &&
    start(async () => {
      const r = await mark(rfpId, requirementId, marked);
      if (!r.ok) return void toast.error(r.message);
      toast(r.message);
      router.refresh();
    });

  const gone = boxes.gone.length > 0 && (
    <p className="text-table text-pretty text-attention">
      {boxes.gone.length === 1 ? `A marked box is no longer in the question’s words: “${boxes.gone[0]}”.` : `Marked boxes are no longer in the question’s words: ${boxes.gone.map((g) => `“${g}”`).join(", ")}.`}
      {canWrite && (
        <>
          {" "}
          <button type="button" onClick={clearGone} className={LINK_ALONE}>
            Clear {boxes.gone.length === 1 ? "it" : "them"}
          </button>
        </>
      )}
    </p>
  );

  if (!canWrite)
    return (
      <div className="flex flex-col gap-1">
        <p className="text-table">
          <span className="text-muted-foreground">Boxes TSI marks: </span>
          {marked.length ? marked.join(", ") : "No box marked"}
        </p>
        {gone}
      </div>
    );

  const stack = boxes.options.some((o) => o.length >= LONG);
  return (
    <div className="flex flex-col gap-1">
      {boxes.options.length > 0 && (
        <fieldset aria-labelledby={legend} className={cn("flex gap-x-5 gap-y-1 text-table", stack ? "flex-col" : "flex-wrap items-baseline")}>
          <legend id={legend} className="float-left mr-5 text-muted-foreground">
            Boxes TSI marks
          </legend>
          {boxes.options.map((o) => (
            <label key={o} className="flex cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
              <Checkbox checked={marked.includes(o)} onCheckedChange={(on) => toggle(o, on === true)} />
              <span className="text-pretty">{o}</span>
            </label>
          ))}
        </fieldset>
      )}
      {gone}
    </div>
  );
}
