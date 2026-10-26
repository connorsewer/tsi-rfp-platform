import { cn } from "@/lib/utils";

/**
 * DESIGN.md rule 4 (v3, PR 4): a section is bare by default, a heading then its content, set apart from the next by
 * space alone. Its heading is `title-sm` 600 with an optional mark before it and one quiet fact or link at the inline
 * end. A section that holds one object a person acts on as a unit (a chart, a queue group) is a `Card` instead.
 * Pages move over one at a time; `v2-coverage.ts` lists the ones that draw bare sections (BARE_SECTIONS).
 */
export function Section({
  id,
  title,
  lead,
  meta,
  children,
  className,
}: {
  /** The heading's id; the section is labelled by it. */
  id: string;
  title: React.ReactNode;
  /** Before the title: a mark such as the system's. */
  lead?: React.ReactNode;
  /** The heading row's inline end: a count, a fact or a link. */
  meta?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-labelledby={id} className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={id} className="flex min-w-0 items-baseline gap-2 text-title-sm font-semibold text-pretty">
          {lead}
          {title}
        </h2>
        {meta && <span className="text-meta text-muted-foreground tabular-nums">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * DESIGN.md rule 4: a well holds the system's read and an object's properties. A tinted ground with no edge and no
 * shadow, so it reads as reference beside the work, never as a card to act on.
 */
export function Well({ children, className, label }: { children: React.ReactNode; className?: string; label?: string }) {
  return (
    <div role={label ? "group" : undefined} aria-label={label} className={cn("flex min-w-0 flex-col rounded-md bg-surface-subtle px-4 py-3", className)}>
      {children}
    </div>
  );
}
