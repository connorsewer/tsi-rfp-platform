"use client";

import { MessageSquare } from "lucide-react";
import { createContext, useContext, useEffect, useRef } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { cn } from "@/lib/utils";
import { useStill } from "./shimmer";

/** What the top bar's Ask button needs from the shell: whether Ask is open, the press, and its sign. Null while Ask is off. */
export interface AskLaunch {
  open: boolean;
  toggle: () => void;
  /** A turn of the person's runs while Ask isn't in front. */
  working: boolean;
  /** Something in Ask waits on the person while Ask isn't showing it: a Needs you, an unpressed card, or a turn that ended while they were away. */
  waiting: boolean;
}

const Launch = createContext<AskLaunch | null>(null);
export const AskLaunchProvider = Launch.Provider;
/** Whether Ask is on here: R2's Add to Ask shows only then. */
export const useAskOn = () => useContext(Launch) !== null;
/** Ask's launch for a page control, such as Today's Ask field: whether it is open, or null while Ask is off. */
export const useAskLaunch = () => useContext(Launch);

/**
 * Ask UI, the top bar: the Ask button beside the search. It does what ⌘J does: opens Ask, brings it
 * in front of Evidence, or closes it. Pressed while Ask is open. While Ask is closed and something
 * in it waits on the person (a turn that stopped with "Needs you", a card nobody pressed), it
 * carries the blue dot that means the next act is theirs (DESIGN.md), named in its label too, and
 * opens that conversation.
 *
 * While a turn of the person's runs and Ask isn't in front, it carries the working dot instead,
 * quiet and never blue, and that dot is the screen's one pulse. One sign per button, so running
 * beats waiting: a card waiting in one conversation while another runs shows from the first read
 * after the run ends, which carries both.
 */
export function AskButton() {
  const launch = useContext(Launch);
  if (!launch) return null;
  const { working, waiting } = launch;
  return (
    <button
      type="button"
      onClick={launch.toggle}
      aria-pressed={launch.open}
      aria-keyshortcuts="Meta+J Control+J"
      aria-label={working ? "Ask, working" : waiting ? "Ask, something is waiting for you" : "Ask"}
      className={cn(
        "relative inline-flex h-7 shrink-0 items-center gap-2 rounded-sm border px-2 text-table outline-none transition-colors duration-(--dur-1) focus-visible:focus-ring motion-safe:active:scale-[0.97]",
        launch.open ? "border-transparent bg-surface-selected text-[var(--link)]" : "border-border-strong bg-surface text-foreground hover:bg-surface-hover",
      )}
    >
      <MessageSquare aria-hidden className="size-4" />
      <span className="max-md:sr-only">Ask</span>
      <KbdHint>⌘J</KbdHint>
      {working ? <WorkingDot /> : waiting && <span aria-hidden data-waiting className="absolute -top-1 -right-1 size-2 rounded-full bg-activity ring-2 ring-surface" />}
    </button>
  );
}

/** Ask at work out of sight. It breathes as the screen's one pulse (`data-pulse`, so the job tray's spinner holds still); under reduced motion it sits still and isn't a pulse. */
function WorkingDot() {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useStill();
  useEffect(() => {
    const el = ref.current;
    if (still || !el || typeof el.animate !== "function") return;
    // Each half on the ease-out token (DESIGN.md Motion: one easing family).
    const ease = "cubic-bezier(0.2, 0, 0, 1)";
    const breath = el.animate([{ opacity: 1, easing: ease }, { opacity: 0.3, easing: ease }, { opacity: 1 }], { duration: 2000, iterations: Infinity });
    return () => breath.cancel();
  }, [still]);
  return <span ref={ref} aria-hidden data-working data-pulse={still ? undefined : ""} className="absolute -top-1 -right-1 size-2 rounded-full bg-tertiary ring-2 ring-surface" />;
}
