import { cn } from "@/lib/utils";

/**
 * The dashed "suggested" mark beside the option the system proposes: AI proposes, a person
 * disposes. Neutral and dashed, never a verdict hue (audit CS3-17: one tag, one height).
 */
export function SuggestedTag({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex h-[18px] items-center rounded-xs border border-dashed border-border-strong bg-surface px-1 text-label-xs font-normal whitespace-nowrap text-muted-foreground", className)}>
      suggested
    </span>
  );
}
