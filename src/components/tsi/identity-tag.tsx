import type { ReactNode } from "react";
import { HUE_CLASS, type IdentityHue } from "@/lib/design/identity";
import { cn } from "@/lib/utils";

/**
 * D-206 identity tag: a line of business, an entity or a requirement's kind as a tinted tag
 * with its word. It names a thing; it never marks a state, a schedule or a verdict.
 */
export function IdentityTag({ hue, children, className }: { hue: IdentityHue; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-sm px-2 text-meta font-medium whitespace-nowrap", HUE_CLASS[hue].tile, className)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", HUE_CLASS[hue].dot)} />
      <span className="truncate">{children}</span>
    </span>
  );
}
