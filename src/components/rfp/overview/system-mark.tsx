import { Cpu } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * D-193 (C3): the one mark on every line the system wrote: its recommendation, its read, the four
 * dimensions, fit, the tier suggestion, win themes and what it noticed. It sits beside what a person
 * recorded, so the page never passes the system's words off as anyone's decision.
 */
export function SystemMark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 text-label-xs text-muted-foreground", className)}>
      <Cpu aria-hidden className="size-3" />
      System
    </span>
  );
}
