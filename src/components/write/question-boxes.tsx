"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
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
  // The marks as pressed, ahead of the page's next read; the ref is the latest set, so a second press
  // before the first save returns builds on the first.
  const [marked, setMarked] = useState(boxes.marked);
  const [gone, setGone] = useState(boxes.gone);
  const latest = useRef({ marked: boxes.marked, gone: boxes.gone });
  // Saves go one after another, so the last press is the last word.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const legend = useId();
  if (!boxes.options.length && !boxes.gone.length) return null;

  const apply = (next: { marked: string[]; gone: string[] }) => {
    latest.current = next;
    setMarked(next.marked);
    setGone(next.gone);
  };
  const save = (next: { marked: string[]; gone: string[] }, before: { marked: string[]; gone: string[] }, said: string | null, undo: () => void) => {
    apply(next);
    queue.current = queue.current.then(async () => {
      const r = await mark(rfpId, requirementId, [...next.marked, ...next.gone]);
      if (!r.ok) {
        apply(before);
        toast.error(r.message);
        return;
      }
      if (said) toast(said, { action: { label: "Undo", onClick: undo } });
      router.refresh();
    });
  };

  // Undo takes back this one press, and keeps any box marked after it.
  const toggle = (option: string, on: boolean, said = true) => {
    const before = latest.current;
    const next = { marked: boxes.options.filter((o) => (o === option ? on : before.marked.includes(o))), gone: before.gone };
    save(next, before, said ? (on ? `Marked “${option}”` : `Unmarked “${option}”`) : null, () => toggle(option, !on, false));
  };

  const clearGone = (cleared = latest.current.gone, said = true) => {
    const before = latest.current;
    const next = { marked: before.marked, gone: said ? before.gone.filter((g) => !cleared.includes(g)) : [...before.gone, ...cleared] };
    save(next, before, said ? `Cleared ${cleared.map((g) => `“${g}”`).join(", ")}` : null, () => clearGone(cleared, false));
  };

  const goneLine = gone.length > 0 && (
    <p className="text-table text-pretty text-attention">
      {gone.length === 1 ? `A marked box is no longer in the question’s words: “${gone[0]}”.` : `Marked boxes are no longer in the question’s words: ${gone.map((g) => `“${g}”`).join(", ")}.`}
      {canWrite && (
        <>
          {" "}
          <button type="button" onClick={() => clearGone()} className={LINK_ALONE}>
            Clear {gone.length === 1 ? "it" : "them"}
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
        {goneLine}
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
      {goneLine}
    </div>
  );
}
