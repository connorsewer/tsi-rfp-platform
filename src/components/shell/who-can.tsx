"use client";

import { cn } from "@/lib/utils";
import { whoCanLine } from "@/lib/shell/who-can-words";
import { useOptionalShellState } from "./shell-state";
import { useRecordFrame } from "@/components/rfp/record-frame";

/**
 * DESIGN.md "Don't render a control for an act the viewer can't take" (design C1): a client part's
 * read of the same rule as `seesWriterEdits()` (and `seesRfpEdits()` inside a closed RFP), from the
 * role the shell already carries. Outside the shell (a test) it assumes a writer, as the server act
 * still decides.
 */
export function useCanWrite(): boolean {
  const closed = useRecordFrame();
  return useOptionalShellState()?.onboarding.role !== "viewer" && !closed;
}

/**
 * The one line that stands where a viewer's hidden control would be: who can take the act, read
 * from the act's gate ("Only writers and super admins can record outcomes."), after an optional
 * line of state ("No answer yet."). Neutral and quiet; never a disabled button.
 */
export function WhoCan({ action, act, lead, className }: { action: string; act: string; lead?: string; className?: string }) {
  // A closed RFP is a record for everyone (design audit B8): there is no act to say who can take,
  // so only the line of state stays.
  const closed = useRecordFrame();
  const line = closed ? lead : lead ? `${lead} ${whoCanLine(action, act)}` : whoCanLine(action, act);
  if (!line) return null;
  return <p className={cn("text-table text-pretty text-muted-foreground", className)}>{line}</p>;
}
