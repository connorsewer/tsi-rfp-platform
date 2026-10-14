import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { OpenOnHash } from "./open-on-hash";

/**
 * One group on a settings-style page: the name and one line on what it governs on the
 * left, the controls on the right; stacked when the frame is narrow. `data-section` lets
 * J and K move between groups (SectionKeys).
 *
 * Beauty pass P6: with a `summary`, the group reads as one line (its name and its state) and
 * opens in place. A link to the group's id opens it. Audit A5-24: `open` starts it open, for a
 * group that needs someone to act.
 */
export function SettingsGroup({
  id,
  title,
  description,
  aside,
  summary,
  open,
  children,
  className,
}: {
  id: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Something about the group as a whole, e.g. a pending-approval marker. */
  aside?: React.ReactNode;
  /** The group's state in a few words; the group then starts folded to this one line. */
  summary?: React.ReactNode;
  /** With a summary: start open, because something in the group needs action. */
  open?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  if (summary !== undefined) {
    return (
      <details id={id} open={open} data-section tabIndex={-1} className={cn("group/sg scroll-mt-4 border-t border-border outline-none first:border-t-0 focus-visible:focus-ring", className)}>
        <OpenOnHash id={id} />
        <summary className="flex cursor-pointer list-none items-center gap-x-3 rounded-xs py-3.5 outline-none select-none focus-visible:focus-ring @2xl:grid @2xl:grid-cols-[13rem_minmax(0,1fr)] @2xl:gap-x-10 [&::-webkit-details-marker]:hidden">
          <span className="flex shrink-0 items-center gap-1.5">
            <ChevronRight aria-hidden className="size-3.5 text-tertiary transition-transform duration-(--dur-1) group-open/sg:rotate-90" />
            <h2 id={`${id}-h`} className="text-table font-semibold">
              {title}
            </h2>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-table text-muted-foreground">
            <span className="min-w-0 truncate tabular-nums">{summary}</span>
          </span>
        </summary>
        <div className="grid gap-x-10 gap-y-3 pt-1 pb-6 @2xl:grid-cols-[13rem_minmax(0,1fr)]">
          <div className="flex flex-col gap-1 pl-5">
            {description && <p className="text-meta text-pretty text-muted-foreground">{description}</p>}
            {/* Design audit B10: the aside may be a link, so it never sits inside the summary (a control in a control). */}
            {aside && <div className="mt-1">{aside}</div>}
          </div>
          <div className="flex min-w-0 flex-col gap-4">{children}</div>
        </div>
      </details>
    );
  }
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

/**
 * B F24: a label and its value on one line. Below @md they stack, both left-aligned, so a wrapped
 * description never ragged-rights against the edge; from @md the value sits right.
 */
export function SettingsRow({ label, children, className }: { label: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <li className={cn("flex min-h-(--row-h) flex-col items-start gap-0.5 border-b border-border py-1.5 text-left text-table @md:flex-row @md:items-center @md:justify-between @md:gap-3", className)}>
      <span className="shrink-0">{label}</span>
      <span className="text-muted-foreground @md:text-right">{children}</span>
    </li>
  );
}
