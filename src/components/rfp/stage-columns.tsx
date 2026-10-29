import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";

/**
 * The read-and-act stage pages (Decide, Checklist, Export): the numbered section cards on the
 * left, and a sticky rail card on the right with the verdict, the counts and the act that is open
 * now, so the act never sits below the reading. Under 56rem the rail stacks above; it comes first in
 * the source too, so the keyboard and a screen reader meet it where the eye does. The rail has no
 * scroller of its own: the page scrolls, and the rail rides along.
 *
 * A page whose one act sits in its main column (Checklist past the deadline, X-17) passes no rail: the act leads at every
 * width, and the column keeps the width it has beside a rail, so the cards don't jump when the rail comes back.
 */
export function StageColumns({ rail, railLabel, children }: { rail: React.ReactNode | null; railLabel: string; children: React.ReactNode }) {
  return (
    <div className="grid items-start gap-card-gap @4xl:grid-cols-[minmax(0,1fr)_20rem]">
      {rail !== null && (
        <aside aria-label={railLabel} className="min-w-0 @4xl:sticky @4xl:top-0 @4xl:col-start-2 @4xl:row-start-1 @4xl:self-start @4xl:pb-4">
          <Card as="div" bodyClassName="flex flex-col gap-4 p-4">
            {rail}
          </Card>
        </aside>
      )}
      <div className="flex min-w-0 flex-col gap-card-gap @4xl:col-start-1 @4xl:row-start-1">{children}</div>
    </div>
  );
}

/** One block of the rail: a quiet sentence-case label, then its content. Blocks after the first sit under a rule. */
export function RailBlock({ id, label, children, className }: { id: string; label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-1.5 border-t border-divider pt-4 first:border-t-0 first:pt-0", className)}>
      <h2 id={id} className="text-meta font-semibold text-muted-foreground">
        {label}
      </h2>
      {children}
    </section>
  );
}
