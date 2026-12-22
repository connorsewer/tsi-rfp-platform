"use client";

import { createContext, useContext } from "react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";
import { AgentMark } from "./agent-mark";

/** Null while Ask is off. */
export interface AskLaunch {
  open: boolean;
  toggle: () => void;
  working: boolean;
  waiting: boolean;
}

const Launch = createContext<AskLaunch | null>(null);
export const AskLaunchProvider = Launch.Provider;
export const useAskOn = () => useContext(Launch) !== null;
/** Null while Ask is off. */
export const useAskLaunch = () => useContext(Launch);

/**
 * The top bar's Ask button, as ⌘J. While Ask is closed and something waits on the person, the mark turns full colour
 * (the "your move" blue, DESIGN.md); while a turn runs out of view the pieces breathe instead, never blue. One sign per
 * button: running beats waiting.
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
