"use client";

import { MessageSquare } from "lucide-react";
import { createContext, useContext } from "react";
import { useShellState } from "@/components/shell/shell-state";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { cn } from "@/lib/utils";

/** What the top bar's Ask button needs from the shell: whether Ask is open, and the press. Null while Ask is off. */
export interface AskLaunch {
  open: boolean;
  toggle: () => void;
}

const Launch = createContext<AskLaunch | null>(null);
export const AskLaunchProvider = Launch.Provider;
/** Whether Ask is on here: R2's Add to Ask shows only then. */
export const useAskOn = () => useContext(Launch) !== null;

/**
 * Ask UI, the top bar: the Ask button beside the search. It does what ⌘J does: opens Ask, brings it
 * in front of Evidence, or closes it. Pressed while Ask is open. While Ask is closed and something
 * in it waits on the person (a turn that stopped with "Needs you", a card nobody pressed), it
 * carries the blue dot that means the next act is theirs (DESIGN.md), named in its label too, and
 * opens that conversation (audit B1).
 */
export function AskButton() {
  const launch = useContext(Launch);
  const { askWaiting } = useShellState();
  if (!launch) return null;
  const waiting = !!askWaiting && !launch.open;
  return (
    <button
      type="button"
      onClick={launch.toggle}
      aria-pressed={launch.open}
      aria-keyshortcuts="Meta+J Control+J"
      aria-label={waiting ? "Ask, something is waiting for you" : "Ask"}
      className={cn(
        "relative inline-flex h-7 shrink-0 items-center gap-2 rounded-sm border px-2 text-table outline-none transition-colors duration-(--dur-1) focus-visible:focus-ring motion-safe:active:scale-[0.97]",
        launch.open ? "border-transparent bg-surface-selected text-[var(--link)]" : "border-border-strong bg-surface text-foreground hover:bg-surface-hover",
      )}
    >
      <MessageSquare aria-hidden className="size-4" />
      <span className="max-md:sr-only">Ask</span>
      <KbdHint>⌘J</KbdHint>
      {waiting && <span aria-hidden data-waiting className="absolute -top-1 -right-1 size-2 rounded-full bg-activity ring-2 ring-surface" />}
    </button>
  );
}
