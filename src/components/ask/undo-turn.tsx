"use client";

import { Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { TurnUndo } from "@/lib/ask/undo";
import type { Undid } from "./use-ask";

/**
 * WO-ask step 2 (S2c): Undo this turn, under a turn that changed something Undo can take back. One
 * quiet button. Once it has run, what came back and what stays, newest first, with focus moved
 * there so it is read out. Undo stops at a change someone has changed since and says to look at it
 * on the page, so the button goes rather than invite a press that changes nothing. A turn whose
 * changes are all back says so. The button waits while a turn runs. R7 §4: it reads as a checkpoint,
 * a thin rule across the conversation with the words at its centre (the look of AI Elements'
 * Checkpoint, none of its code: Undo stays ours).
 */
export function UndoTurn({ state, idle, undo }: { state: TurnUndo | undefined; idle: boolean; undo: () => Promise<Undid> }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Undid | null>(null);
  const outcome = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (said) outcome.current?.focus({ preventScroll: true });
  }, [said]);

  const open = state?.open ?? 0;
  if (!open && !state?.undone && !said) return null;

  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setSaid(await undo());
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      {said ? (
        <div ref={outcome} tabIndex={-1} className="flex flex-col gap-1 text-table text-pretty outline-none">
          <p className={said.ok ? "text-muted-foreground" : "text-destructive"}>{said.message}</p>
          {said.reversed.length + said.kept.length > 0 && (
            <ul className="flex flex-col gap-0.5 text-meta text-tertiary">
              {said.reversed.map((what, i) => (
                <li key={`r${i}`}>Undone: {what}</li>
              ))}
              {said.kept.map((k, i) => (
                <li key={`k${i}`}>
                  Stays: {k.what}. {k.why}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        !open && <Checkpoint>Undone.</Checkpoint>
      )}
      {open > 0 && !(said && !said.ok) && (
        <Checkpoint>
          <span>{open === 1 ? "Changed 1 thing" : `Changed ${open} things`}</span>
          <span aria-hidden>·</span>
          <Button size="xs" variant="ghost" disabled={busy || !idle} data-pending={busy || undefined} onClick={() => void go()} className="gap-1 text-muted-foreground">
            <Undo2 aria-hidden />
            Undo this turn
          </Button>
        </Checkpoint>
      )}
    </div>
  );
}

/** A rule across the conversation with its words in the middle. */
function Checkpoint({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-meta text-tertiary">
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
      <span className="flex shrink-0 items-center gap-1.5">{children}</span>
      <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
    </div>
  );
}
