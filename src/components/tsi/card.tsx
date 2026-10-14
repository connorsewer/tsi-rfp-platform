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
  children,
  className,
  bodyClassName,
  as: Tag = "section",
}: {
  /** The heading's id; the card is labelled by it. */
  id?: string;
  title?: React.ReactNode;
  /** The header band's inline end: a count, a fact or a link. */
  meta?: React.ReactNode;
  /** Beside the title: a mark such as the system's. */
  lead?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
  as?: "section" | "div";
}) {
  return (
    <Tag aria-labelledby={title && id ? id : undefined} className={cn("min-w-0 overflow-hidden rounded-md border border-border bg-surface shadow-raised", className)}>
      {title && (
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-divider bg-surface-subtle px-4 py-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <h2 id={id} className="text-table font-semibold">
              {title}
            </h2>
            {lead}
          </div>
          {meta && <div className="text-meta text-muted-foreground tabular-nums">{meta}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </Tag>
  );
}
