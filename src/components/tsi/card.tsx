import { cn } from "@/lib/utils";

/**
 * D-206 (DESIGN.md Elevation): one unit of work on the work panel. A `surface-subtle` header band
 * with the card's title and, at the inline end, its count or a link; `rounded.md`, a 1 px border and
 * the raised shadow. Rows inside are split by `divider`. A card never sits inside a card.
 */
export function Card({
  id,
  title,
  meta,
  lead,
  actions,
  children,
  className,
  bodyClassName,
  as: Tag = "section",
  heading: Heading = "h2",
  oneRow = false,
  attrs,
}: {
  /** The heading's id; the card is labelled by it. */
  id?: string;
  title?: React.ReactNode;
  /** The header band's inline end: a count, a fact or a link. */
  meta?: React.ReactNode;
  /** Beside the title: a mark such as the system's. */
  lead?: React.ReactNode;
  /** The band's acts, at the inline end after the meta: one primary at most (rule 10). */
  actions?: React.ReactNode;
  /** Left out, the card is its band alone: a fact that fits in the band's meta. */
  children?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  as?: "section" | "div";
  /** The title's level: h3 where the card sits under a panel's own h2 (Ask's cards). */
  heading?: "h2" | "h3";
  /** The band stays one row, its acts at the end, and a long title wraps in its own column: a card in a narrow panel (Ask's). */
  oneRow?: boolean;
  /** More attributes for the card's own element: its id, tab stop or data hooks (a numbered stage section's). */
  attrs?: React.HTMLAttributes<HTMLElement> & { [data: `data-${string}`]: string | undefined };
}) {
  return (
    <Tag aria-labelledby={title && id ? id : undefined} {...attrs} className={cn("min-w-0 overflow-hidden rounded-md border border-border bg-surface-raised shadow-raised", className)}>
      {title && (
        <div className={cn("flex min-h-10 items-center justify-between gap-x-3 gap-y-1 border-b border-divider bg-surface-subtle px-4 py-2", !oneRow && "flex-wrap")}>
          {/* The lead wraps under the title when the band is too narrow for both (a stage section on a phone). */}
          <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1", oneRow && "flex-1")}>
            <Heading id={id} className={cn("text-table font-semibold", oneRow && "text-pretty")}>
              {title}
            </Heading>
            {lead && <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">{lead}</div>}
          </div>
          {(meta || actions) && (
            <div className={cn("flex items-center gap-x-3 gap-y-1", oneRow ? "shrink-0" : "flex-wrap")}>
              {meta && <div className={cn("text-meta text-muted-foreground tabular-nums", oneRow && "whitespace-nowrap")}>{meta}</div>}
              {actions && <div className={cn("flex items-center gap-2", !oneRow && "flex-wrap")}>{actions}</div>}
            </div>
          )}
        </div>
      )}
      {children != null && children !== false && <div className={bodyClassName}>{children}</div>}
    </Tag>
  );
}
