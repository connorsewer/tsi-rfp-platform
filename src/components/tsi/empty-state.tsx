import { cn } from "@/lib/utils";

/**
 * Nothing to show (rule 14, change 14). One anatomy: left-aligned at the content's start, one
 * sentence in muted body text, one act. No heading unless the whole page is empty (`as="h1"`,
 * not found and error), never centred, and an icon only there too. `inline` is one quiet line
 * where a list or chart would be; it never keeps the height of the thing it replaces. `panel` is
 * for a page or pane with nothing in it yet.
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  variant = "inline",
  as,
  className,
}: {
  /** The one sentence of what is missing. */
  title: React.ReactNode;
  /** Optional second half of the sentence, in tertiary text. */
  body?: React.ReactNode;
  action?: React.ReactNode;
  /** Drawn only when `as="h1"` (rule 14: an icon only on not-found). */
  icon?: React.ReactNode;
  variant?: "inline" | "panel";
  /** `h1` when the panel is the whole page (not found, error): it then has a heading, set at page-title size. */
  as?: "h1";
  className?: string;
}) {
  if (as === "h1") {
    return (
      <div className={cn("flex flex-col items-start gap-2 py-10", className)}>
        {icon && <div className="mb-1 text-tertiary [&_svg]:size-5">{icon}</div>}
        <h1 className="text-title font-semibold text-balance">{title}</h1>
        {body && <p className="max-w-md text-body text-pretty text-muted-foreground">{body}</p>}
        {action && <div className="mt-2">{action}</div>}
      </div>
    );
  }
  if (variant === "inline") {
    return (
      <p className={cn("flex flex-wrap items-center gap-x-1.5 py-2 text-table text-muted-foreground", className)}>
        <span>{title}</span>
        {body && <span className="text-tertiary">{body}</span>}
        {action && <span className="ml-1">{action}</span>}
      </p>
    );
  }
  return (
    <div className={cn("flex flex-col items-start gap-3 py-4", className)}>
      <p className="max-w-md text-body text-pretty text-muted-foreground">
        {title}
        {body && <>{typeof title === "string" && !/[.!?:]$/.test(title) ? "." : ""} {body}</>}
      </p>
      {action}
    </div>
  );
}
