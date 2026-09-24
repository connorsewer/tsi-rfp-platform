import { cn } from "@/lib/utils";

/**
 * One group on a settings-style page: the name and one line on what it governs on the
 * left, the controls on the right; stacked when the frame is narrow. `data-section` lets
 * J and K move between groups (SectionKeys).
 */
export function SettingsGroup({
  id,
  title,
  description,
  aside,
  children,
  className,
}: {
  id: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Something about the group as a whole, e.g. a pending-approval marker. */
  aside?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      id={id}
      data-section
      tabIndex={-1}
      aria-labelledby={`${id}-h`}
      className={cn(
        "grid scroll-mt-4 gap-x-10 gap-y-3 border-t border-border py-6 outline-none first:border-t-0 first:pt-0 focus-visible:focus-ring @2xl:grid-cols-[13rem_minmax(0,1fr)]",
        className,
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-h`} className="text-table font-semibold">
          {title}
        </h2>
        {description && <p className="text-meta text-pretty text-muted-foreground">{description}</p>}
        {aside && <div className="mt-1">{aside}</div>}
      </div>
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </section>
  );
}
