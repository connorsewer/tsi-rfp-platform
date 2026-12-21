"use client";

import { Search, X } from "lucide-react";
import { Children, createContext, forwardRef, Fragment, isValidElement, useCallback, useContext, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { MoreMenu } from "@/components/tsi/more-menu";
import { BarLayout } from "@/components/tsi/sub-nav";
import { cn } from "@/lib/utils";

/**
 * D-285: a phone's filter row, one line that scrolls sideways out to the bar's own gutter. A bar padded other
 * than 16 px sets --bar-gutter, so the row never overhangs it. Its 8 px above and below (taken back by the
 * negative margin) is where a chip's 44 px press reaches (D-287, D-293), since the scrolling row clips.
 */
const PHONE_ROW =
  "@max-xl/bar:mx-[calc(-1*var(--bar-gutter,1rem))] @max-xl/bar:-my-1.5 @max-xl/bar:flex-nowrap @max-xl/bar:overflow-x-auto @max-xl/bar:px-[var(--bar-gutter,1rem)] @max-xl/bar:py-2 @max-xl/bar:[scrollbar-width:none]";
/** Where an act past the first waits below a tablet's width: its own button hides there and its item shows in More. */
const IN_MORE = "@max-3xl/bar:hidden";

/** A count an act's button shows that someone has to act on: 62 and "to confirm". */
export type ToolbarFlag = { n: number; words: string };
type Waiting = { item: () => ReactNode; flag?: ToolbarFlag; always?: boolean };
type Register = (key: number, item: () => ReactNode, flag?: ToolbarFlag, always?: boolean) => () => void;
const Slot = createContext<{ key: number; register: Register; squeezed: boolean; first: boolean } | null>(null);

/** How an act waits in More: `shown` false leaves it out (default true); `always` puts it there at every width (D-376). */
export type ToolbarActOptions = { shown?: boolean; flag?: ToolbarFlag; always?: boolean };

/**
 * For an act drawn in a `ListToolbar`'s `acts`: past the first, below a tablet's width it waits in the toolbar's
 * More menu (rule 10). `item` draws it there (a `DropdownMenuItem` that opens what its button opens, so the dialog
 * stays with the act and outlives the menu). Returns the class for the act's own button, empty where it isn't in a
 * toolbar or is the first act. An act that doesn't call this always keeps its button. `flag` is a count the act's
 * button shows that someone has to act on ("62 to confirm"): while the act waits in More, More's own button shows
 * the number (its full words in its name), so the count is never out of sight (D-305).
 */
export function useToolbarAct(item: () => ReactNode, { shown = true, flag, always = false }: ToolbarActOptions = {}): string {
  const slot = useContext(Slot);
  const ref = useRef(item);
  useLayoutEffect(() => {
    ref.current = item;
  });
  const key = slot?.key;
  // The first act keeps its button at every width; only an act that always waits in More goes there from first place.
  const waits = shown && (always || !slot?.first);
  const register = slot?.register;
  const n = flag?.n;
  const words = flag?.words;
  useLayoutEffect(
    () => (register && key !== undefined && waits ? register(key, () => ref.current(), n !== undefined && words ? { n, words } : undefined, always) : undefined),
    [register, key, waits, n, words, always],
  );
  return slot && waits ? (slot.squeezed || always ? "hidden" : IN_MORE) : "";
}

/**
 * D-376: an act that waits in More at every width: a region keeps one primary and one secondary (rule 7), and the
 * acts a person reaches for less often (Read the RFP again, the compliance matrix, closed expert reviews) are More's.
 * `flag` puts a count that waits on someone on More's own button, as `useToolbarAct`'s does.
 */
export function InMore({ item, flag }: { item: () => ReactNode; flag?: ToolbarFlag }) {
  useToolbarAct(item, { flag, always: true });
  return null;
}

/** An act that has no button in the toolbar row, only an item in More below a tablet's width (the row says it elsewhere). */
export function MoreOnly({ item }: { item: () => ReactNode }) {
  useToolbarAct(item);
  return null;
}

/** Acts as a flat list: a fragment's children count one by one, and nothing drawn counts as nothing. */
function flat(node: ReactNode): ReactNode[] {
  return Children.toArray(node).flatMap((c) => (isValidElement<{ children?: ReactNode }>(c) && c.type === Fragment ? flat(c.props.children) : [c]));
}

export type ToolbarFit = { need: number | null; stack: number | null };
const UNFIT: ToolbarFit = { need: null, stack: null };

/**
 * D-305, D-400: what the bar does next, from one measure of its row. `need` is the width the whole row needed when it
 * last ran past its edge (every act past the first then waits in More); `stack` is the width the one row still needed
 * with those acts in More, Find at its narrowest and the track a select. Past that nothing is left to give, so the bar
 * takes its two-row layout. Each comes back only once the bar is as wide as it needed, never at the width that sent it,
 * so the bar cannot flip between two layouts at one width. While stacked, `need` stays set: the acts stay in More, as
 * the bar's narrow two rows keep them, and come back only once the one row has their own width again.
 */
export function nextFit(s: ToolbarFit, seen: { width: number; across: boolean; content: number; narrow: boolean }): ToolbarFit {
  // Below a tablet's width the bar is two rows by its own rule, and every act past the first is More's already.
  if (seen.narrow) return s.need === null && s.stack === null ? s : UNFIT;
  if (s.stack !== null) return seen.width >= s.stack ? { need: s.need, stack: null } : s;
  if (!seen.across) return s;
  const over = seen.content > seen.width + 1;
  if (s.need === null) return over ? { need: seen.content, stack: null } : s;
  if (seen.width >= s.need) return UNFIT;
  return over ? { need: s.need, stack: seen.content } : s;
}

/**
 * One list toolbar (DESIGN.md rule 16). The list's count sits on its own line above it; the toolbar
 * holds, in this order, the views (a Segmented track), the facets, Find, then the secondary acts at
 * the end. From a tablet's width up it is one row that never wraps: Find gives up width first, then
 * a track that won't fit becomes a select (sub-nav.tsx measures the row). Narrower, two rows at most:
 * the views and facets, then Find with the first act beside it and every act past the first in More
 * (`useToolbarAct`). With no Find it is one row at every width: the acts close the filters' row, and a track
 * that won't fit beside them becomes a select.
 *
 * D-305: a wide row that still runs past its edge with Find at its narrowest (long filter names, a long act) puts
 * every act past the first in More, as a narrower bar does; it takes them back once the row has the room it needed.
 *
 * D-285: at a phone's width Find and its acts come first, and the views and facets are one row that scrolls
 * sideways to the pane's edges (the track stays a track there), as Jira and GitHub do on a phone.
 */
export function ListToolbar({ filters, find, acts, className }: { filters?: ReactNode; find?: ReactNode; acts?: ReactNode; className?: string }) {
  const list = flat(acts);
  const [more, setMore] = useState<Map<number, Waiting>>(() => new Map());
  const register = useCallback<Register>((key, item, flag, always) => {
    setMore((m) => new Map(m).set(key, { item, flag, always }));
    return () =>
      setMore((m) => {
        const next = new Map(m);
        next.delete(key);
        return next;
      });
  }, []);
  const row = useRef<HTMLDivElement>(null);
  const [state, setFit] = useState<ToolbarFit>(UNFIT);
  const { need, stack } = state;
  const now = useRef(state);
  useLayoutEffect(() => {
    now.current = state;
  });
  // A step to two rows waits one frame and measures again: a track that will not fit becomes a select in its own
  // measure (sub-nav.tsx), which can come after this one, and the select has its turn first (rule 16's order).
  const later = useRef(0);
  const fit = useCallback(() => {
    const seen = () => {
      const el = row.current;
      if (!el) return null;
      // A tablet's width: the 48rem where the bar's own @3xl rules start.
      const narrow = el.clientWidth < 48 * parseFloat(getComputedStyle(document.documentElement).fontSize);
      return { width: el.clientWidth, across: getComputedStyle(el).flexDirection === "row", content: el.scrollWidth, narrow };
    };
    const first = seen();
    if (!first) return;
    const next = nextFit(now.current, first);
    cancelAnimationFrame(later.current);
    if (next.stack !== null && now.current.stack === null) {
      later.current = requestAnimationFrame(() => {
        const again = seen();
        if (again) setFit((t) => (t.stack === null ? nextFit(t, again) : t));
      });
      return;
    }
    if (next !== now.current) setFit(next);
  }, []);
  useLayoutEffect(() => () => cancelAnimationFrame(later.current), []);
  // The row's box resizes with the window; a chip that grows (a facet's value picked) only changes what is in it, so
  // the row is measured again after every render too. Each measure sets state only when the answer changes. A bar
  // with no act for More is measured too: it can still run past its edge, and then it stacks (D-400).
  useLayoutEffect(() => {
    fit();
  });
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const stacked = stack !== null;
  const squeezed = need !== null;
  // D-376: with an act that always waits in More, the menu shows at every width, so which other items it holds follows
  // the bar's width here (a portal's items can't read the bar's container query).
  const bar = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const always = [...more.values()].some((w) => w.always);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el || !always) return;
    const check = () => setNarrow(el.clientWidth < 48 * parseFloat(getComputedStyle(document.documentElement).fontSize));
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [always]);
  const waiting = [...more.entries()].filter(([, w]) => !always || w.always || narrow || squeezed);
  const drawn = list.map((act, i) => (
    <Slot.Provider key={isValidElement(act) && act.key != null ? act.key : i} value={{ key: i, register, squeezed, first: i === 0 }}>
      {act}
    </Slot.Provider>
  ));
  const flags = waiting.flatMap(([, w]) => (w.flag ? [w.flag] : []));
  const menu = waiting.length > 0 && (
    <span className={cn("contents", !squeezed && !always && "@3xl/bar:hidden")}>
      <MoreMenu
        label={
          flags.length > 0 ? (
            <>
              More
              {flags.map((f) => (
                // D-376: on a narrow bar the count is left off the button (a bare number reads as nothing); the act in the menu says it.
                <span key={f.words} className="hidden font-semibold tabular-nums @xl/bar:inline">
                  {" · "}
                  {f.n} {f.words}
                </span>
              ))}
            </>
          ) : undefined
        }
      >
        {waiting
          .sort(([a], [b]) => a - b)
          .map(([key, w]) => (
            <Fragment key={key}>{w.item()}</Fragment>
          ))}
      </MoreMenu>
    </span>
  );
  if (!find) {
    return (
      <div ref={bar} className={cn("@container/bar", className)}>
        <div className="flex min-w-0 items-center gap-2">
          {filters}
          {list.length > 0 && (
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {drawn}
              {menu}
            </div>
          )}
        </div>
      </div>
    );
  }
  return (
    <BarLayout.Provider value={stacked ? "stacked" : "row"}>
      <div ref={bar} className={cn("@container/bar", className)}>
        {/* On a phone Find shows first (column-reverse); the page order keeps the views first, as a wide bar shows them and
            its keyboard users meet them. */}
        <div
          ref={row}
          data-stacked={stacked || undefined}
          data-fit={need === null ? "row" : stacked ? "stacked" : "more"}
          className={cn("flex flex-col gap-2 @max-xl/bar:flex-col-reverse", !stacked && "@3xl/bar:flex-row @3xl/bar:flex-nowrap @3xl/bar:items-center")}
        >
          {filters && <PhoneRow stacked={stacked}>{filters}</PhoneRow>}
          {/* Stacked (D-400), Find and the acts keep the wide row's place at the end: Find's own ml-auto takes them there. */}
          <div className={cn("flex min-w-0 items-center gap-2", !stacked && "@3xl/bar:contents")}>
            {find}
            {list.length > 0 && (
              <div className={cn("flex shrink-0 items-center gap-2", !stacked && "@3xl/bar:contents")}>
                {drawn}
                {menu}
              </div>
            )}
          </div>
        </div>
      </div>
    </BarLayout.Provider>
  );
}

/**
 * The views and facets. On a phone (D-285) one row that scrolls sideways; its edge fades while a chip is still out of
 * view that way, so the row says it scrolls (as the stage bar's does).
 */
function PhoneRow({ children, stacked }: { children: ReactNode; stacked: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ start: false, end: false });
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const check = () => {
      const cs = getComputedStyle(row);
      const scrolls = cs.overflowX !== "visible";
      // Past the gutter padding, not the box: a chip that's whole in view never fades.
      const start = scrolls && row.scrollLeft > parseFloat(cs.paddingLeft) + 1;
      const end = scrolls && row.scrollLeft + row.clientWidth < row.scrollWidth - parseFloat(cs.paddingRight) - 1;
      setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(row);
    row.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      row.removeEventListener("scroll", check);
    };
  }, []);
  return (
    <div
      ref={ref}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-2",
        !stacked && "@3xl/bar:contents",
        PHONE_ROW,
        fade.end && !fade.start && "[mask-image:linear-gradient(to_right,black_calc(100%-32px),transparent)]",
        fade.start && !fade.end && "[mask-image:linear-gradient(to_left,black_calc(100%-32px),transparent)]",
        fade.start && fade.end && "[mask-image:linear-gradient(to_right,transparent,black_32px,black_calc(100%-32px),transparent)]",
      )}
    >
      {children}
    </div>
  );
}

/**
 * Find, the one search field a list has: "Find…" in the field, what it finds in its accessible
 * name, Escape clears it. Two widths, by where it sits (X-9, PR 6b): in a toolbar row (`row`, the default) it takes
 * the room the row has left, from 144 px up to 280 px, and in a `ListToolbar` it gives up width first; at the head of a
 * list pane (`pane`) it runs the pane's width. One height, the control's.
 */
export const FindField = forwardRef<
  HTMLInputElement,
  {
    value: string;
    onChange: (q: string | null) => void;
    label: string;
    placeholder?: string;
    fit?: "row" | "pane";
    /** Runs before Find's own keys; a handler that calls preventDefault keeps Escape from clearing. */
    onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
    autoFocus?: boolean;
    className?: string;
  }
>(function FindField({ value, onChange, label, placeholder = "Find…", fit = "row", onKeyDown, autoFocus, className }, ref) {
  return (
    <label
      data-shrink
      className={cn(
        "flex h-(--control-h) pointer-coarse:h-11 items-center gap-2 rounded-sm border border-input bg-surface px-2 transition-colors duration-(--dur-1) ease-out-ui focus-within:border-focus",
        fit === "row" ? "min-w-24 flex-1 @3xl/bar:ml-auto @3xl/bar:max-w-[280px] @3xl/bar:min-w-36" : "w-full",
        className,
      )}
    >
      <Search aria-hidden className="size-3.5 shrink-0 text-tertiary" />
      <input
        ref={ref}
        aria-label={label}
        type="search"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value || null)}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (!e.defaultPrevented && e.key === "Escape") {
            e.currentTarget.blur();
            onChange(null);
          }
        }}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-table outline-none placeholder:text-tertiary [&::-webkit-search-cancel-button]:hidden"
      />
      {value ? (
        // A phone has no Escape key, so a field with words in it shows a clear button; on touch it is 44 px.
        <button
          type="button"
          aria-label={`Clear ${label}`}
          onClick={(e) => {
            // The button leaves with the words, so focus goes back to the field, not the page.
            e.currentTarget.closest("label")?.querySelector("input")?.focus();
            onChange(null);
          }}
          className="relative -mr-1 grid size-5 shrink-0 place-items-center rounded-xs text-tertiary hover:text-foreground focus-visible:focus-ring pointer-coarse:after:absolute pointer-coarse:after:-inset-3"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </label>
  );
});
