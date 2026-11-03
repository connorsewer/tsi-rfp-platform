import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { OpenOnHash } from "./open-on-hash";
import { Card } from "./card";

/**
 * One group on a settings-style page, drawn as the shared card (D-206): the name in the band, then its
 * state line, if any, and the controls. No line on what the group is for (D-361). `data-section` lets J and K move between groups
 * (SectionKeys). A page stacks its groups with the card gap.
 *
 * With a `summary`, the group is a row in a card the page draws around its groups: its name and its
 * state on one line, opening in place. A link to the group's id opens it. `open` starts it open, for a
 * group that needs someone to act.
 */
export function SettingsGroup({
  id,
  title,
  state,
  aside,
  summary,
  meta,
  open,
  children,
  className,
}: {
  id: string;
  title: React.ReactNode;
  /** The group's state, a limit or a consequence, in a sentence or two. Never what the group is for (D-361). */
  state?: React.ReactNode;
  /** Something about the group as a whole, e.g. a pending-approval marker. */
  aside?: React.ReactNode;
  /** The group's state in a few words; the group then starts folded to this one line. */
  summary?: React.ReactNode;
  /** The band's inline end, on a group that isn't folded: a count, or "None yet" when it is empty. */
  meta?: React.ReactNode;
  /** With a summary: start open, because something in the group needs action. */
  open?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const body = (
    <div className="flex flex-col gap-4 p-4">
      {(state || aside) && (
        <div className="flex flex-col gap-1">
          {state && <p className="max-w-[72ch] text-meta text-pretty text-muted-foreground">{state}</p>}
          {/* The aside may be a link, so it never sits inside the summary (a control in a control). */}
          {aside && <div className="mt-1">{aside}</div>}
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </div>
  );
  if (summary !== undefined) {
    // A folded group is a row in the page's one card (rows split by `divider`), never a card of one line.
    return (
      // No tabIndex on the <details>: Chromium then drops its <summary> from the Tab order. J and K focus the summary.
      <details id={id} open={open} data-section className={cn("group/sg scroll-mt-4 border-t border-divider first:border-t-0", className)}>
        <OpenOnHash id={id} />
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2.5 outline-none select-none hover:bg-surface-hover focus-visible:focus-ring focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden">
          <span className="flex shrink-0 items-center gap-1.5">
            <ChevronRight aria-hidden className="size-3.5 text-tertiary transition-transform duration-(--dur-1) group-open/sg:rotate-90" />
            <h2 id={`${id}-h`} className="text-table font-semibold">
              {title}
            </h2>
          </span>
          {/* Below @md the state sits under the name, indented past the chevron, and wraps rather than clipping. */}
          <span className="min-w-0 basis-full pl-5 text-meta text-muted-foreground tabular-nums @md:basis-auto @md:truncate @md:pl-0">{summary}</span>
        </summary>
        <div className="@md:pl-5">{body}</div>
      </details>
    );
  }
  return (
    <Card id={`${id}-h`} title={title} meta={meta} className={cn("scroll-mt-4 outline-none focus-visible:focus-ring", className)} attrs={{ id, "data-section": "", tabIndex: -1 }}>
      {body}
    </Card>
  );
}
