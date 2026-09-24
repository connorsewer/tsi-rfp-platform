import { cn } from "@/lib/utils";

export function PageHeader({ title, lede, actions }: { title: string; lede?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg leading-6 font-semibold text-balance">{title}</h1>
        {lede && <p className="mt-0.5 max-w-2xl text-[13px] text-pretty text-muted-foreground">{lede}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Panel({
  children,
  className,
  scrollLabel,
}: {
  children: React.ReactNode;
  className?: string;
  /** Set when the panel scrolls: a scrollable region needs a name and keyboard focus. */
  scrollLabel?: string;
}) {
  return (
    <div
      className={cn("rounded-md border border-border bg-card", className)}
      {...(scrollLabel ? { role: "region", "aria-label": scrollLabel, tabIndex: 0 } : {})}
    >
      {children}
    </div>
  );
}
