import { CircleX } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * DESIGN.md Color: an error is the one non-verdict use of `gov-contradicts`, and it always carries the icon and words,
 * never a bare red sentence. Forms pass `role="alert"` (the default); a failure already on the page when it loads
 * (a job that stopped) passes `quiet` so a screen reader doesn't announce it on arrival.
 * `inline quiet` is also the form for a failed row in a table or log (Activity, the mailbox, CRM writes): the failure
 * is the row's state, shown in place, not a fresh alert.
 * A paragraph is `text-table` unless `className` names another size; an inline one takes the size of the text around it.
 * The icon sits on the first line.
 */
export function FormError({
  children,
  className,
  id,
  role = "alert",
  inline = false,
  quiet = false,
}: {
  children: React.ReactNode;
  className?: string;
  id?: string;
  role?: "alert" | "status";
  /** Already on the page when it loads: no live role. */
  quiet?: boolean;
  /** A span in running text instead of its own paragraph. */
  inline?: boolean;
}) {
  const Tag = inline ? "span" : "p";
  return (
    <Tag
      id={id}
      role={quiet ? undefined : role}
      className={cn(inline ? "inline-flex items-baseline gap-1" : "flex items-start gap-1.5 text-table", "text-pretty text-gov-contradicts", className)}
    >
      <CircleX aria-hidden className={cn("size-[1em] shrink-0", inline ? "translate-y-[0.125em] self-start" : "mt-[0.2em]")} />
      <span className="min-w-0">{children}</span>
    </Tag>
  );
}
