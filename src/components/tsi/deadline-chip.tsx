import { Clock } from "lucide-react";
import { deadlineState } from "@/lib/rfp/deadline-state";
import { cn } from "@/lib/utils";
import { Tip } from "./tip";

/**
 * D-288 (DESIGN.md rule 1): time gets the attention family, drawn in ink and never a hue, so "late" can't
 * be read as the verdict red. Late is a filled ink chip with a clock and the time in words ("Late 2 days");
 * late and the person's own is the filled blue chip; due within a week is an ink outline; further off it is
 * plain words. Each carries its words, so it reads in grayscale.
 *
 * D-290: the words are relative. `exact` is the deadline on both clocks (D-053, D-164), shown on hover.
 */
export function DeadlineChip({
  deadline,
  timezone,
  exact,
  mine = false,
  now,
  className,
}: {
  deadline: string | null;
  timezone?: string | null;
  exact?: string;
  /** Late and the person's own: the one filled blue chip (DESIGN.md rule 3). */
  mine?: boolean;
  now?: Date;
  className?: string;
}) {
  const state = deadlineState(deadline, timezone, now);
  if (!state) return null;
  const look =
    state.kind === "late"
      ? mine
        ? "bg-blue-600 text-on-you-chip"
        : "bg-attention text-surface"
      : state.kind === "soon"
        ? "border border-attention text-foreground"
        : "px-0 text-muted-foreground";
  return (
    <Tip plain text={exact}>
      <span data-deadline={state.kind} className={cn("inline-flex h-6 shrink-0 items-center gap-1 rounded-xs px-1.5 text-control font-medium whitespace-nowrap tabular-nums", look, className)}>
        {state.kind !== "later" && <Clock aria-hidden className="size-3.5" />}
        {state.words}
      </span>
    </Tip>
  );
}
