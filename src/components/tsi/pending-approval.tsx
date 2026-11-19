import { Scale } from "lucide-react";
import Link from "@/components/ui/link";
import { cn } from "@/lib/utils";
import { Tip } from "@/components/tsi/tip";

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
    <Tip text={title}><Link
      href={href}
      className={cn(
        // The shared ring, and a 24 px hit area (WCAG 2.5.8) around the one-line marker; on a phone (meta 14) it wraps
        // rather than run past the pane.
        "relative inline-flex max-w-full items-center gap-1 border-b border-dotted border-border-strong text-meta whitespace-nowrap text-muted-foreground max-sm:whitespace-normal outline-none after:absolute after:-inset-x-1 after:-inset-y-1 after:content-[''] hover:text-foreground focus-visible:focus-ring",
        className,
      )}
    >
      <Scale aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">{text}</span>
    </Link></Tip>
  );
}
