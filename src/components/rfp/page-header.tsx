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

export function EmptyState({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 px-6 py-12">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="max-w-md text-pretty text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  );
}

/** What a module will fill in. Says what appears here and who builds it. */
export function Placeholder({ title, body }: { title: string; body: string }) {
  return (
    <Panel className="p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-2 max-w-2xl text-pretty text-sm text-muted-foreground">{body}</p>
    </Panel>
  );
}

/**
 * WO-UI-09. Inside an RFP the stage bar names the page, so a tab carries no title or
 * intro: the name stays for screen readers, and the one sentence that states a rule
 * sits as a help line beside the tab's actions.
 */
export function TabBar({ title, help, actions }: { title: string; help?: React.ReactNode; actions?: React.ReactNode }) {
  if (!help && !actions) return <h2 className="sr-only">{title}</h2>;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <h2 className="sr-only">{title}</h2>
      {help ? <p className="max-w-2xl min-w-0 text-[13px] text-pretty text-muted-foreground">{help}</p> : <span />}
      {actions}
    </div>
  );
}
