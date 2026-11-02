"use client";

import { createContext, useContext } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";
import { AgentMark } from "./agent-mark";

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
/** Whether Ask is on here: Add to Ask shows only then. */
export const useAskOn = () => useContext(Launch) !== null;
/** Ask's launch for a page control, such as Today's Ask field: whether it is open, or null while Ask is off. */
export const useAskLaunch = () => useContext(Launch);

/**
 * Ask UI, the top bar: the Ask Signet button beside the search. It does what ⌘J does: opens Ask,
 * brings it in front of Evidence, or closes it. Pressed while Ask is open. It wears the Signet
 * mark (D-228): the one-colour mark at rest, in the button's own text colour.
 *
 * While Ask is closed and something in it waits on the person (a turn that stopped with "Needs
 * you", a card nobody pressed), the mark turns full colour: its blue square is the blue that means
 * the next act is theirs (DESIGN.md), named in its label too, and the press opens that conversation.
 *
 * While a turn of the person's runs and Ask isn't in front, the mark's pieces breathe instead,
 * quiet and in the text colour, never blue, and that motion is the screen's one pulse. One sign per
 * button, so running beats waiting: a card waiting in one conversation while another runs shows
 * from the first read after the run ends, which carries both.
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
      aria-label={working ? "Ask Signet, working" : waiting ? "Ask Signet, something is waiting for you" : "Ask Signet"}
      data-working={working || undefined}
      data-waiting={(!working && waiting) || undefined}
      className={cn(
        HIT_Y,
        "inline-flex h-7 shrink-0 items-center justify-center pointer-coarse:min-w-11 gap-2 rounded-sm border px-2 text-table outline-none transition-colors duration-(--dur-1) focus-visible:focus-ring motion-safe:active:scale-[0.97]",
        launch.open ? "border-transparent bg-surface-selected text-[var(--link)]" : "border-border-strong bg-surface text-foreground hover:bg-surface-hover",
      )}
    >
      {/* Full colour only while the next act is the person's; one colour while it works or rests. */}
      <AgentMark className="size-4" mono={working || !waiting} working={working} />
      <span className="max-md:sr-only">Ask Signet</span>
      <KbdHint>⌘J</KbdHint>
    </button>
  );
}
