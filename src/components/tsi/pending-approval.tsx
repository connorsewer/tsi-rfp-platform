import { Scale } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/**
 * A policy value from src/config/policy.ts that nobody has approved yet.
 * Configuration, not evidence, so it isn't amber (DESIGN.md "Pending-approval marker").
 */
export function PendingApproval({
  approver,
  subject,
  className,
  href = "/policy",
  title = "Policy values are proposals until the named approver signs off",
}: {
  approver?: string | null;
  /** What is pending ("48-hour SLA"), so the marker can't be read as the record beside it waiting on someone. */
  subject?: string;
  className?: string;
  href?: string;
  title?: string;
}) {
  const pending = subject ? `${subject} pending approval` : "Pending approval";
  const text = approver ? `${pending}: ${approver}` : pending;
  return (
    <Link
      href={href}
      title={title}
      className={cn(
        "inline-flex items-center gap-1 border-b border-dotted border-border-strong text-meta whitespace-nowrap text-muted-foreground hover:text-foreground",
        className,
      )}
    >
      <Scale aria-hidden className="size-3.5" />
      {text}
    </Link>
  );
}
