"use client";

import { useState, type ReactNode } from "react";
import { recordedJustNow } from "@/components/tsi/human-act";
import { SPRING } from "@/lib/shell/motion";
import { cn } from "@/lib/utils";

/**
 * Audit 2 P10. After a record, the next act settles into the pane, so the move reads as the
 * result of the record. Opening an act with J/K or a click paints it still.
 */
export function ActSettle({ children }: { children: ReactNode }) {
  const [fresh] = useState(recordedJustNow);
  return <div className={cn("flex min-h-0 flex-1 flex-col", fresh && "animate-in fade-in slide-in-from-bottom-1 duration-(--dur-3)", fresh && SPRING)}>{children}</div>;
}
