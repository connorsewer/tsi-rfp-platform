import { cn } from "@/lib/utils";

/**
 * The read-and-act stage pages (Decide, Checklist, Export): the numbered sections on the
 * left, and a sticky rail on the right with the verdict, the counts and the act that is open
 * now, so the act never sits below the reading. Under 56rem the rail stacks above.
 */
export function StageColumns({ rail, railLabel, children }: { rail: React.ReactNode; railLabel: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-x-10 gap-y-8 @min-[56rem]:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex min-w-0 flex-col gap-8 @min-[56rem]:order-first">{children}</div>
      <aside
        aria-label={railLabel}
        className="order-first flex min-w-0 flex-col gap-5 @min-[56rem]:sticky @min-[56rem]:top-0 @min-[56rem]:order-none @min-[56rem]:-mr-2 @min-[56rem]:max-h-[calc(100dvh-12rem)] @min-[56rem]:self-start @min-[56rem]:overflow-y-auto @min-[56rem]:pr-2 @min-[56rem]:pb-4"
      >
        {rail}
      </aside>
    </div>
  );
}

/** One block of the rail: a quiet sentence-case label (audit 2 RF-31), then its content. Blocks after the first sit under a rule. */
export function RailBlock({ id, label, children, className }: { id: string; label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={cn("flex flex-col gap-1.5 border-t border-border pt-5 first:border-t-0 first:pt-0", className)}>
      <h2 id={id} className="text-meta font-semibold text-muted-foreground">
        {label}
      </h2>
      {children}
    </section>
  );
}
