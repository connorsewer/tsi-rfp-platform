"use client";

import { Search, X } from "lucide-react";
import { Children, createContext, forwardRef, Fragment, isValidElement, useCallback, useContext, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from "react";
import { MoreMenu } from "@/components/tsi/more-menu";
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

type Register = (key: number, item: () => ReactNode) => () => void;
const Slot = createContext<{ key: number; register: Register } | null>(null);

/**
 * For an act drawn in a `ListToolbar`'s `acts`: past the first, below a tablet's width it waits in the toolbar's
 * More menu (rule 10). `item` draws it there (a `DropdownMenuItem` that opens what its button opens, so the dialog
 * stays with the act and outlives the menu). Returns the class for the act's own button, empty where it isn't in a
 * toolbar or is the first act. An act that doesn't call this always keeps its button.
 */
export function useToolbarAct(item: () => ReactNode, on = true): string {
  const slot = useContext(Slot);
  const ref = useRef(item);
  useLayoutEffect(() => {
    ref.current = item;
  });
  const key = slot?.key;
  const register = slot?.register;
  useLayoutEffect(() => (register && key !== undefined && on ? register(key, () => ref.current()) : undefined), [register, key, on]);
  return slot && on ? IN_MORE : "";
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

/**
 * One list toolbar (DESIGN.md rule 16). The list's count sits on its own line above it; the toolbar
 * holds, in this order, the views (a Segmented track), the facets, Find, then the secondary acts at
 * the end. From a tablet's width up it is one row that never wraps: Find gives up width first, then
 * a track that won't fit becomes a select (sub-nav.tsx measures the row). Narrower, two rows at most:
 * the views and facets, then Find with the first act beside it and every act past the first in More
 * (`useToolbarAct`). With no Find it is one row at every width: the acts close the filters' row, and a track
 * that won't fit beside them becomes a select.
 *
 * D-285: at a phone's width Find and its acts come first, and the views and facets are one row that scrolls
 * sideways to the pane's edges (the track stays a track there), as Jira and GitHub do on a phone.
 */
export function ListToolbar({ filters, find, acts, className }: { filters?: ReactNode; find?: ReactNode; acts?: ReactNode; className?: string }) {
  const list = flat(acts);
  const [more, setMore] = useState<Map<number, () => ReactNode>>(() => new Map());
  const register = useCallback<Register>((key, item) => {
    setMore((m) => new Map(m).set(key, item));
    return () =>
      setMore((m) => {
        const next = new Map(m);
        next.delete(key);
        return next;
      });
  }, []);
  const drawn = list.map((act, i) =>
    i === 0 ? (
      act
    ) : (
      <Slot.Provider key={isValidElement(act) && act.key != null ? act.key : i} value={{ key: i, register }}>
        {act}
      </Slot.Provider>
    ),
  );
  const menu = more.size > 0 && (
    <span className="contents @3xl/bar:hidden">
      <MoreMenu>
        {[...more.entries()]
          .sort(([a], [b]) => a - b)
          .map(([key, item]) => (
            <Fragment key={key}>{item()}</Fragment>
          ))}
      </MoreMenu>
    </span>
  );
  if (!find) {
    return (
      <div className={cn("@container/bar", className)}>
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
    <div className={cn("@container/bar", className)}>
      {/* On a phone Find shows first (column-reverse); the page order keeps the views first, as a wide bar shows them and
          its keyboard users meet them. */}
      <div className="flex flex-col gap-2 @max-xl/bar:flex-col-reverse @3xl/bar:flex-row @3xl/bar:flex-nowrap @3xl/bar:items-center">
        {filters && <PhoneRow>{filters}</PhoneRow>}
        <div className="flex min-w-0 items-center gap-2 @3xl/bar:contents">
          {find}
          {list.length > 0 && (
            <div className="flex shrink-0 items-center gap-2 @3xl/bar:contents">
              {drawn}
              {menu}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The views and facets. On a phone (D-285) one row that scrolls sideways; its edge fades while a chip is still out of
 * view that way, so the row says it scrolls (as the stage bar's does).
 */
function PhoneRow({ children }: { children: ReactNode }) {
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
        "flex min-w-0 flex-wrap items-center gap-2 @3xl/bar:contents",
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
