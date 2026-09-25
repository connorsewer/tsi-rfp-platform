"use client";

import Link from "next/link";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { cn } from "@/lib/utils";

/**
 * One segmented control for the whole app (audit DS-05). A `track` with a raised segment for
 * the selected item; the radii are concentric (container `rounded-sm` with `p-0.5`, segments
 * `rounded-xs`).
 */
const TRACK = "inline-flex h-(--control-h) w-fit max-w-full items-center overflow-x-auto rounded-sm bg-track p-0.5";
const SEGMENT =
  "inline-flex h-full shrink-0 items-center gap-1.5 rounded-xs px-2.5 text-table font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring [&_svg]:size-3.5 [&_svg]:shrink-0";
const ON = "bg-surface text-foreground shadow-raised";
const COUNT = "text-meta font-normal text-muted-foreground tabular-nums";

export interface SubNavItem {
  href: string;
  label: React.ReactNode;
  /** A count shown after the label, e.g. open items. */
  count?: number | null;
  active?: boolean;
}

/** Views that are pages: each segment is a link, the current one carries `aria-current`. */
export function SubNav({ items, label, className }: { items: SubNavItem[]; label: string; className?: string }) {
  return (
    <nav aria-label={label} className={cn(TRACK, className)}>
      {items.map((it) => (
        <Link key={it.href} href={it.href} aria-current={it.active ? "page" : undefined} className={cn(SEGMENT, it.active && ON)}>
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
