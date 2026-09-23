import { Scale } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * A policy value from src/config/policy.ts that nobody has approved yet.
 * Configuration, not evidence, so it isn't amber (DESIGN.md "Pending-approval marker").
 */
export function PendingApproval({ approver, className }: { approver?: string | null; className?: string }) {
  const text = approver ? `Pending approval: ${approver}` : "Pending approval";
  return (
    <Link
      href="/policy"
      title="Policy values are proposals until the named approver signs off"
      className={cn(
        "inline-flex items-center gap-1 border-b border-dotted border-border-strong text-xs whitespace-nowrap text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <Scale aria-hidden className="size-3.5" />
      {text}
    </Link>
  );
}
