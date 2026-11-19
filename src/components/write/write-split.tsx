"use client";

import { ChevronDown, ChevronLeft, ChevronUp } from "lucide-react";
import Link from "@/components/ui/link";
import { createContext, useContext, useState } from "react";
import { cn } from "@/lib/utils";
import { LINK_ALONE, LINK_QUIET } from "@/components/tsi/text-link";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/tsi/tip";

const BAR = cn(LINK_ALONE, "flex h-10 shrink-0 items-center gap-1 border-b border-border bg-surface px-(--gutter) text-table focus-visible:-outline-offset-2 @2xl:hidden");

/** D-100: the list says when it's moving to another answer, so the answer pane can show it's waiting. */
const MovingContext = createContext<(moving: boolean) => void>(() => {});
export const useSetMoving = () => useContext(MovingContext);

/** Where the list goes from the answer on screen: the rows either side as filtered, and the next question with no draft. */
export interface AnswerSteps {
  prev: (() => void) | null;
  next: (() => void) | null;
  undrafted: { label: string; href: string; go: () => void } | null;
}
const NO_STEPS: AnswerSteps = { prev: null, next: null, undrafted: null };
const StepsContext = createContext<AnswerSteps>(NO_STEPS);
const SetStepsContext = createContext<(steps: AnswerSteps) => void>(() => {});
/** The list says where its steps go, so the answer can offer them. */
export const useSetSteps = () => useContext(SetStepsContext);

/** A 44 px press area to a touch around a 28 px button, drawn by nothing. */
const TOUCH = "relative pointer-coarse:size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-2";

/** The question before and after in the list, as J and K walk it; the keys are named in each tooltip. */
export function AnswerStepArrows({ className }: { className?: string }) {
  const { prev, next } = useContext(StepsContext);
  if (!prev && !next) return null;
  // As WorkbenchStep's: the first question has no Previous and the last no Next; nothing is drawn disabled.
  const arrow = (run: (() => void) | null, name: string, key: string, Icon: typeof ChevronUp) =>
    run ? (
      <Tip text={`${name} · ${key}`}>
        <Button type="button" variant="outline" size="icon-sm" aria-label={name} aria-keyshortcuts={key} className={TOUCH} onClick={run}>
          <Icon aria-hidden />
        </Button>
      </Tip>
    ) : (
      <span aria-hidden className="size-7" />
    );
  return (
    <span className={cn("flex shrink-0 gap-1 pointer-coarse:gap-4", className)}>
      {arrow(prev, "Previous question", "K", ChevronUp)}
      {arrow(next, "Next question", "J", ChevronDown)}
    </span>
  );
}

/** The next question in the list with no draft, skipping the drafted ones between; nothing when every other one has a draft. */
export function NextUndrafted({ className }: { className?: string }) {
  const { undrafted } = useContext(StepsContext);
  if (!undrafted) return null;
  return (
    <Link
      href={undrafted.href}
      scroll={false}
      onClick={(e) => {
        // A plain click goes through the list's move, as a row's does; a new tab stays a link.
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        undrafted.go();
      }}
      className={cn(LINK_QUIET, "w-fit text-table", className)}
    >
      Next question with no draft: <span className="tabular-nums">{undrafted.label}</span>
    </Link>
  );
}

/**
 * Write's list and answer side by side, or stacked on a narrow screen:
 * under 640 px the answer shows first and the list opens in its place. Picking a question
 * closes the list again. From 760 px the list grows with the screen, 300 to 420 px.
 */
export function WriteSplit({ list, current, children }: { list: React.ReactNode; current: string | null; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [steps, setSteps] = useState<AnswerSteps>(NO_STEPS);
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    setSeen(current);
    setOpen(false);
  }

  return (
    <MovingContext.Provider value={setMoving}>
    <SetStepsContext.Provider value={setSteps}>
    <StepsContext.Provider value={steps}>
    <div className="grid h-full min-h-0 grid-cols-1 @2xl:grid-cols-[256px_minmax(0,1fr)] @3xl:grid-cols-[clamp(300px,24cqw,420px)_minmax(0,1fr)]">
      <div className={cn("flex min-h-0 flex-col @max-2xl:hidden", open && "@max-2xl:flex")}>
        <button type="button" onClick={() => setOpen(false)} className={BAR}>
          <ChevronLeft aria-hidden className="size-4" />
          Back to the answer
        </button>
        <div className="min-h-0 flex-1">{list}</div>
      </div>
      {/* The answer on screen dims once the next one has taken longer than a moment to arrive. */}
      <div
        aria-busy={moving || undefined}
        className={cn("flex min-h-0 min-w-0 flex-col transition-opacity duration-(--dur-2)", moving && "opacity-60 delay-150", open && "@max-2xl:hidden")}
      >
        <button type="button" onClick={() => setOpen(true)} className={BAR}>
          <ChevronLeft aria-hidden className="size-4" />
          All questions
        </button>
        {children}
      </div>
    </div>
    </StepsContext.Provider>
    </SetStepsContext.Provider>
    </MovingContext.Provider>
  );
}
