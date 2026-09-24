import { cn } from "@/lib/utils";

/**
 * Nothing to show. `inline` is one quiet line where a list or chart would be; it never keeps
 * the height of the thing it replaces. `panel` is for a page or pane with nothing in it yet,
 * and says what fills it and how to start.
 */
export function EmptyState({
  title,
  body,
  action,
  icon,
  variant = "inline",
  as: Heading = "h2",
  className,
}: {
  title: React.ReactNode;
  body?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  variant?: "inline" | "panel";
  /** `h1` when the panel is the whole page (not found, error): it is then set at page-title size. */
  as?: "h1" | "h2";
  className?: string;
}) {
  if (variant === "inline") {
    return (
      <p className={cn("flex items-center gap-1.5 py-2 text-table text-muted-foreground", className)}>
        {icon}
        <span>{title}</span>
        {body && <span className="text-tertiary">{body}</span>}
        {action && <span className="ml-1">{action}</span>}
      </p>
    );
  }
  return (
    <div className={cn("flex flex-col items-start gap-2 py-10", className)}>
      {icon && <div className="mb-1 text-tertiary [&_svg]:size-5">{icon}</div>}
      <Heading className={cn("font-semibold text-balance", Heading === "h1" ? "text-title" : "text-title-sm")}>{title}</Heading>
      {body && <p className="max-w-md text-body text-pretty text-muted-foreground">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
