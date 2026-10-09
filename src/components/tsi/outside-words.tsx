import { Quote } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * DESIGN.md Voice, "Outside text is marked": words that came from outside TSI (an agent's request,
 * a buyer file, a similar bid) sit under a line that says whose they are, never as the app's own
 * words beside an act. `from` finishes "In …'s words" ("the agent", "the buyer's file").
 */
export function OutsideWords({ from, children, className }: { from: string; children: React.ReactNode; className?: string }) {
  return (
    <figure className={cn("flex flex-col gap-1", className)}>
      <figcaption className="flex items-center gap-1 text-meta text-tertiary">
        <Quote aria-hidden className="size-3" />
        In {from} words, not checked by TSI
      </figcaption>
      <blockquote className="border-l-2 border-border pl-2.5 text-table text-pretty whitespace-pre-line text-muted-foreground">{children}</blockquote>
    </figure>
  );
}
