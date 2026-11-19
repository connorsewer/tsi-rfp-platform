"use client";

import Link from "@/components/ui/link";
import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChoiceSelect } from "@/components/tsi/choice-select";
import { cn } from "@/lib/utils";

/**
 * One segmented control for the whole app. A `track` with a raised segment for
 * the selected item; the radii are concentric (container `rounded-sm` with `p-0.5`, segments
 * `rounded-xs`). The track is for filters, a choice that narrows what's on screen.
 */
const TRACK = "inline-flex h-(--control-h) w-fit max-w-full items-center overflow-x-auto rounded-sm bg-track p-0.5";
const SEGMENT =
  "inline-flex h-full shrink-0 items-center gap-1.5 rounded-xs px-2.5 text-control font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring focus-visible:-outline-offset-2 [&_svg]:size-3.5 [&_svg]:shrink-0";
const ON = "bg-surface text-foreground shadow-raised";
const COUNT = "text-meta font-normal text-muted-foreground tabular-nums";

/**
 * Views that are pages read as tabs, an underline on a hairline, so they never look
 * like the filter track under them. The hairline is an inset shadow, so a row that already draws
 * its own bottom border (the stage bar's views row) passes `rule={false}`.
 */
const TABS = "flex w-full max-w-full min-w-0 items-end gap-5 overflow-x-auto [scrollbar-width:none]";
const RULE = "shadow-[inset_0_-1px_0_var(--border)]";
const TAB =
  "-mb-px inline-flex h-9 pointer-coarse:h-11 pointer-coarse:min-w-11 shrink-0 items-center justify-center gap-1.5 border-b-2 border-transparent text-control font-medium whitespace-nowrap text-muted-foreground outline-none transition-colors duration-(--dur-1) hover:text-foreground focus-visible:focus-ring focus-visible:-outline-offset-2 [&_svg]:size-3.5 [&_svg]:shrink-0";
const TAB_ON = "border-foreground text-foreground";

export interface SubNavItem {
  href: string;
  label: React.ReactNode;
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
  // Where the views scroll sideways (a phone), the one on screen is scrolled into view (rule 4).
  const ref = useRef<HTMLElement>(null);
  const activeHref = items.find((it) => it.active)?.href;
  useEffect(() => {
    const nav = ref.current;
    const tab = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !tab || nav.scrollWidth <= nav.clientWidth) return;
    const left = tab.offsetLeft - nav.offsetLeft;
    if (left < nav.scrollLeft || left + tab.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = left - (nav.clientWidth - tab.offsetWidth) / 2;
  }, [activeHref]);
  // D-13: while a tab is out of view the row fades at that edge, so a cut label reads as scrolled, not broken.
  const [fade, setFade] = useState({ start: false, end: false });
  useLayoutEffect(() => {
    const nav = ref.current;
    if (!nav || !tabs) return;
    const check = () => {
      const start = nav.scrollLeft > 1;
      const end = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
      setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(nav);
    nav.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      nav.removeEventListener("scroll", check);
    };
  }, [tabs, activeHref]);
  const mask = fade.end && !fade.start ? "[mask-image:linear-gradient(to_right,black_calc(100%-40px),transparent)]" : fade.start && !fade.end ? "[mask-image:linear-gradient(to_left,black_calc(100%-40px),transparent)]" : fade.start && fade.end ? "[mask-image:linear-gradient(to_right,transparent,black_40px,black_calc(100%-40px),transparent)]" : "";
  return (
    <nav ref={ref} aria-label={label} className={cn(tabs ? cn(TABS, rule && RULE, mask) : TRACK, className)}>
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

/**
 * D-400: which layout a list toolbar has (one row or two). A track in it measures again when this changes: the box it is
 * laid out in changes then, and a box that becomes `display: contents` sends no resize of its own.
 */
export const BarLayout = createContext<string>("");

export interface SegmentedOption<V extends string> {
  value: V;
  label: React.ReactNode;
  count?: number | null;
  disabled?: boolean;
  /** An accessible name when the label is an icon or a short form (CS3-18). */
  name?: string;
  /** What the select says for this choice when the track becomes one, where the count lives inside `label`. */
  selectLabel?: string;
}

/**
 * A choice between views of the same data, in place. Arrow keys move between segments.
 * DESIGN.md rule 16: the track fits on one line in its row; where it wouldn't, it renders as a
 * select that names the current choice and its count. The track's own width is kept from when it
 * last showed, so the row widening again brings it back.
 */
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
  const box = useRef<HTMLDivElement>(null);
  const natural = useRef(0);
  const [fits, setFits] = useState(true);
  const [measured, setMeasured] = useState(false);
  const layout = useContext(BarLayout);
  useLayoutEffect(() => {
    let row = rowOf(box.current);
    if (!row) return setMeasured(true);
    const check = () => {
      // D-400: the row is looked up on every measure, since a toolbar that takes two rows lays the track out in another box.
      const now = rowOf(box.current);
      if (now && now !== row) {
        if (row) ro.unobserve(row);
        ro.observe(now);
        row = now;
      }
      if (!row) return;
      const track = box.current?.querySelector<HTMLElement>("[data-track]");
      if (track) natural.current = track.scrollWidth;
      // A row that scrolls sideways (a phone's toolbar) has room for the whole track.
      const scrolls = /auto|scroll/.test(getComputedStyle(row).overflowX);
      setFits(scrolls || natural.current + beside(row, box.current!) <= row.clientWidth + 1);
      setMeasured(true);
    };
    const ro = new ResizeObserver(check);
    check();
    ro.observe(row);
    // A segment grows without the row moving when its words change width (the page font arriving).
    box.current?.querySelectorAll<HTMLElement>("[data-track] > *").forEach((segment) => ro.observe(segment));
    return () => ro.disconnect();
  }, [options.length, fits, layout]);
  const word = (o: SegmentedOption<V>) => o.name ?? (typeof o.label === "string" ? o.label : o.value);

  return (
    <div ref={box} data-slot="fit" data-measured={measured || undefined} className="contents">
      {fits ? <Track options={options} value={value} onValueChange={onValueChange} label={label} className={className} wide={wide} /> : (
        <ChoiceSelect
          aria-label={label}
          value={value}
          onValueChange={(v) => onValueChange(v as V)}
          options={options.map((o) => ({ value: o.value, label: o.selectLabel ?? (o.count != null ? `${word(o)} · ${o.count}` : word(o)) }))}
          className="w-fit max-w-full min-w-40"
        />
      )}
    </div>
  );
}

/**
 * In a one-line toolbar (a flex row that doesn't wrap), the room its other controls need: their
 * widths, a shrinking control (`data-shrink`, like Find) at its min width, and the gaps between them.
 */
function beside(row: HTMLElement, self: HTMLElement): number {
  const style = getComputedStyle(row);
  if (!style.display.includes("flex") || style.flexWrap !== "nowrap" || !style.flexDirection.startsWith("row")) return 0;
  const others = laidOut(row, self).filter((c) => c.getClientRects().length > 0);
  const gap = parseFloat(style.columnGap) || 0;
  return others.reduce((sum, c) => sum + (c.dataset.shrink !== undefined ? parseFloat(getComputedStyle(c).minWidth) || 0 : c.offsetWidth) + gap, 0);
}

const flat = (el: Element | null) => !!el && el instanceof HTMLElement && getComputedStyle(el).display === "contents";

/** The box the track is laid out in: the nearest parent that isn't `display: contents`. */
function rowOf(el: HTMLElement | null): HTMLElement | null {
  let row = el?.parentElement ?? null;
  while (row && flat(row)) row = row.parentElement;
  return row;
}

/** A row's laid-out children, looking through `display: contents` wrappers (a group that is one row wide and two narrow). */
function laidOut(row: HTMLElement, self: HTMLElement): HTMLElement[] {
  return [...row.children].flatMap((c) => (c === self || !(c instanceof HTMLElement) ? [] : flat(c) ? laidOut(c, self) : [c]));
}

function Track<V extends string>({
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
  wide?: boolean;
}) {
  return (
    <ToggleGroup
      data-track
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
