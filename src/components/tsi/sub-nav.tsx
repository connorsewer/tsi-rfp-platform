"use client";

import Link from "next/link";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { cn } from "@/lib/utils";

/**
 * One segmented control for the whole app (audit DS-05). A `track` with a raised segment for
 * the selected item; the radii are concentric (container `rounded-sm` with `p-0.5`, segments
 * `rounded-xs`). Audit 6 P2: the track is for filters, a choice that narrows what's on screen.
 */
const TRACK = "inline-flex h-(--control-h) w-fit max-w-full items-center overflow-x-auto rounded-sm bg-track p-0.5";
const SEGMENT =
  "inline-flex h-full shrink-0 items-center gap-1.5 rounded-xs px-2.5 text-table font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring focus-visible:-outline-offset-2 [&_svg]:size-3.5 [&_svg]:shrink-0";
const ON = "bg-surface text-foreground shadow-raised";
const COUNT = "text-meta font-normal text-muted-foreground tabular-nums";

/**
 * Audit 6 P2: views that are pages read as tabs, an underline on a hairline, so they never look
 * like the filter track under them. The hairline is an inset shadow, so a row that already draws
 * its own bottom border (the stage bar's views row) passes `rule={false}`.
 */
const TABS = "flex w-full max-w-full min-w-0 items-end gap-5 overflow-x-auto [scrollbar-width:none]";
const RULE = "shadow-[inset_0_-1px_0_var(--border)]";
const TAB =
  "-mb-px inline-flex h-9 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-table font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring focus-visible:-outline-offset-2 [&_svg]:size-3.5 [&_svg]:shrink-0";
const TAB_ON = "border-foreground text-foreground";

export interface SubNavItem {
  href: string;
  label: React.ReactNode;
  /** A count shown after the label, e.g. open items. */
  count?: number | null;
  active?: boolean;
}

/**
 * Views that are pages: each one is a link, the current one carries `aria-current`. Tabs by
 * default; `variant="segmented"` for a set of links that filters one list (Library › To review).
 */
export function SubNav({
  items,
  label,
  className,
  variant = "tabs",
  rule = true,
}: {
  items: SubNavItem[];
  label: string;
  className?: string;
  variant?: "tabs" | "segmented";
  rule?: boolean;
}) {
  const tabs = variant === "tabs";
  return (
    <nav aria-label={label} className={cn(tabs ? cn(TABS, rule && RULE) : TRACK, className)}>
      {items.map((it) => (
        <Link
          key={it.href}
          href={it.href}
          aria-current={it.active ? "page" : undefined}
          className={tabs ? cn(TAB, it.active && TAB_ON) : cn(SEGMENT, it.active && ON)}
        >
          {it.label}
          {it.count != null && <span className={COUNT}>{it.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

export interface SegmentedOption<V extends string> {
  value: V;
  label: React.ReactNode;
  count?: number | null;
  disabled?: boolean;
  /** An accessible name when the label is an icon or a short form (CS3-18). */
  name?: string;
}

/** A choice between views of the same data, in place. Arrow keys move between segments. */
export function Segmented<V extends string>({
  options,
  value,
  onValueChange,
  label,
  className,
  wide,
}: {
  options: SegmentedOption<V>[];
  value: V;
  onValueChange: (value: V) => void;
  label: string;
  className?: string;
  /** Segments share the track's width, for a control that fills its column (CS3-18). */
  wide?: boolean;
}) {
  return (
    <ToggleGroup
      aria-label={label}
      value={[value]}
      onValueChange={(next) => {
        const v = next[0] as V | undefined;
        if (v !== undefined) onValueChange(v);
      }}
      className={cn(TRACK, wide && "w-full", className)}
    >
      {options.map((o) => (
        <Toggle
          key={o.value}
          value={o.value}
          disabled={o.disabled}
          aria-label={o.name && o.count != null ? `${o.name}, ${o.count}` : o.name}
          title={o.name}
          className={cn(SEGMENT, wide && "flex-auto justify-center", "data-pressed:bg-surface data-pressed:text-foreground data-pressed:shadow-raised disabled:opacity-50")}
        >
          {o.label}
          {o.count != null && <span className={COUNT}>{o.count}</span>}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}
