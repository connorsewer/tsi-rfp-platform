"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { activatable } from "@/components/library/keys";
import { Citation } from "@/components/rfp/citation";
import { useDragSheet } from "@/components/tsi/drag-sheet";
import { usePhone } from "@/components/tsi/use-phone";
import { cn } from "@/lib/utils";
import type { CitationRef } from "@/lib/extract/requirements-view";

/**
 * package.md row sheet, docked under the table instead of over it, so the evidence panel
 * stays free for the citation the row points at. Esc and the close button dismiss it. On a phone,
 * where the whole page scrolls, it holds to the foot of the screen instead. That test is the
 * viewport, not the pane: a desktop table pane narrowed by the source pane still scrolls on its own.
 *
 * Focus (D-100 rule 4): opening a row moves focus to the dock's heading, so Tab
 * reaches the row's form next; J and K still move rows. Closing returns focus to the row.
 *
 * D-287: on a phone it is a bottom sheet. Its handle (or a drag on its header) takes it to full height and back,
 * a drag down from half height closes it, and Previous and Next in its header stand in for J and K.
 */
/** Previous and Next remount the dock for the next row; a full-height sheet stays full for it. */
let carryFull = false;
/** The sheet's height as Previous or Next leaves it: the next row's sheet keeps it, so its buttons stay under the thumb while the row's page crop loads. */
let carryHeight = 0;

/** Previous and Next in the header on a phone. `at` is the open row's place in the rows shown (-1 when a filter hides it) of `total`; `noun` names them ("requirement"). */
export type DockStep = { prev: () => void; next: () => void; at: number; total: number; noun: string };

export function Dock({
  label,
  title,
  hint = "J and K move to the next row",
  rowId,
  step,
  onClose,
  children,
}: {
  label: string;
  title: React.ReactNode;
  hint?: string;
  /** The open row's `data-row`: focus comes here on open and goes back to the row on close. */
  rowId?: string;
  step?: DockStep;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [full, setFull] = useState(() => {
    const was = carryFull;
    carryFull = false;
    return was;
  });
  const [floor] = useState(() => {
    const was = carryHeight;
    carryHeight = 0;
    return was;
  });
  const go = (to: () => void) => () => {
    carryFull = full;
    carryHeight = section.current?.offsetHeight ?? 0;
    to();
  };
  const drag = useDragSheet({ onDown: () => (full ? setFull(false) : onClose()), onUp: full ? undefined : () => setFull(true) });
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!rowId) return;
    // Only when the person is on the table or already in the dock, never out of a field elsewhere.
    const at = document.activeElement;
    if (at && at !== document.body && !at.closest("[data-row]") && !section.current?.contains(at)) return;
    heading.current?.focus({ preventScroll: true });
  }, [rowId]);
  const lastRow = useRef(rowId);
  useEffect(() => {
    lastRow.current = rowId;
    // A dock that steps without remounting (no key) never reads the carries: drop them, so no later dock does.
    carryFull = false;
    carryHeight = 0;
  }, [rowId]);
  // On close only (not when J or K swaps the open row): back to the row it was opened from.
  useLayoutEffect(() => {
    const dock = section.current;
    return () => {
      const id = lastRow.current;
      const at = document.activeElement;
      if (!id || !(at === document.body || (at && dock?.contains(at)))) return;
      requestAnimationFrame(() => {
        // J or K remounted the dock for the next row: it has focus already.
        if (document.activeElement?.closest("[data-dock]")) return;
        const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
        // The row itself when it is the tab stop, else its first control.
        const target = row && row.tabIndex >= 0 ? row : (row?.querySelector<HTMLElement>("a[href], button, [tabindex='0']") ?? row);
        if (!row || !target) return;
        if (target === row && !row.hasAttribute("tabindex")) row.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
      });
    };
  }, []);
  // A phone's control answers a 44 px press (D-293) and keeps the header's 28 px line.
  const PRESS = "inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover focus-visible:focus-ring max-sm:-my-2 max-sm:size-11";
  // On a phone the sheet is fixed to the foot of the screen (sticky would stop at the list's top, under a tall
  // header); the room it takes stays in the page, so the last rows still scroll up above it.
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = section.current;
    if (!el || full) return;
    const ro = new ResizeObserver(() => setRoom(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [full]);
  // On a phone the row it came from stays in view, just above the sheet, as Previous and Next walk the list.
  const phone = usePhone();
  useEffect(() => {
    if (!phone || !rowId) return;
    const show = () => {
      const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(rowId)}"]`);
      const sheet = section.current;
      if (!row || !sheet) return;
      let scroller = row.parentElement;
      // The nearest box that scrolls (the table's frame is one only on a desktop).
      while (scroller && !(/auto|scroll/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight)) scroller = scroller.parentElement;
      if (!scroller) return;
      const at = row.getBoundingClientRect();
      const top = scroller.getBoundingClientRect().top;
      const bottom = sheet.getBoundingClientRect().top - 12;
      if (at.bottom > bottom) scroller.scrollBy({ top: Math.min(at.bottom - bottom, at.top - top) });
      else if (at.top < top) scroller.scrollBy({ top: at.top - top });
    };
    // Again each time the sheet changes size while it settles (the row's page crop loading), and once the header
    // has folded, which moves the row without resizing the sheet; until the person touches the page or a second has passed.
    const frame = requestAnimationFrame(show);
    const folded = setTimeout(show, 450);
    const sheet = section.current;
    const ro = new ResizeObserver(() => show());
    if (sheet) ro.observe(sheet);
    const stop = () => {
      ro.disconnect();
      clearTimeout(folded);
    };
    const later = setTimeout(stop, 1000);
    window.addEventListener("touchstart", stop, { once: true, passive: true });
    window.addEventListener("wheel", stop, { once: true, passive: true });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(later);
      stop();
      window.removeEventListener("touchstart", stop);
      window.removeEventListener("wheel", stop);
    };
  }, [phone, rowId]);
  return (
    <>
    <div aria-hidden style={{ height: room }} className="shrink-0 sm:hidden" />
    <section
      ref={section}
      data-dock
      data-full={full || undefined}
      aria-label={label}
      style={phone && floor && !full ? { height: floor, ...drag.style } : drag.style}
      className={cn(
        "max-h-[58%] shrink-0 overflow-y-auto border-t-2 border-border-strong bg-surface max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-30 max-sm:max-h-[60dvh] max-sm:rounded-t-lg max-sm:border-t max-sm:shadow-overlay max-sm:transition-[max-height] max-sm:duration-(--dur-3) max-sm:ease-out-ui",
        full && "max-sm:h-[calc(100dvh-var(--spacing-topbar))] max-sm:max-h-[calc(100dvh-var(--spacing-topbar))]",
      )}
    >
      {/* Only a phone's sheet drags; a desktop dock (a touch laptop's too) stays put. */}
      <div {...(phone ? drag.handle : {})} className="sticky top-0 z-10 border-b border-border bg-surface max-sm:touch-none">
        {/* The handle is a 44 px press; the header's line sits over its lower half and lets a press between its parts through to it. */}
        <button
          type="button"
          data-grab
          onClick={() => !drag.dragged() && setFull(!full)}
          aria-label={full ? "Show the list again" : "Full height"}
          aria-expanded={full}
          className="flex h-11 w-full justify-center pt-2 outline-none focus-visible:focus-ring sm:hidden"
        >
          <span aria-hidden className="h-1 w-9 rounded-full bg-border-strong" />
        </button>
        <div className="flex items-center gap-2 px-6 py-2 max-sm:pointer-events-none max-sm:-mt-6 max-sm:px-4 max-sm:*:pointer-events-auto">
          <h2 ref={heading} tabIndex={-1} className="min-w-0 truncate text-table font-semibold outline-none">
            {title}
          </h2>
          {step && step.at >= 0 && (
            <span className="shrink-0 text-body text-muted-foreground tabular-nums sm:hidden">
              <span aria-hidden>· </span>
              {step.at + 1} of {step.total}
            </span>
          )}
          <span className="ml-auto hidden text-meta text-tertiary @xl:inline">{hint}</span>
          {step && (
            <span className="ml-auto flex items-center sm:hidden">
              <button type="button" onClick={go(step.prev)} disabled={step.at <= 0} aria-label={`Previous ${step.noun}`} className={cn(PRESS, "disabled:opacity-40")}>
                <ChevronUp aria-hidden className="size-4" />
              </button>
              <button type="button" onClick={go(step.next)} disabled={step.at < 0 || step.at === step.total - 1} aria-label={`Next ${step.noun}`} className={cn(PRESS, "disabled:opacity-40")}>
                <ChevronDown aria-hidden className="size-4" />
              </button>
            </span>
          )}
          <button type="button" onClick={onClose} aria-label="Close" className={cn(PRESS, !step && "max-sm:ml-auto")}>
            <X aria-hidden className="size-4" />
          </button>
        </div>
      </div>
      {children}
    </section>
    </>
  );
}

/** Numbered citations that open in the evidence panel; the excerpt shows under each when asked. */
export function CitationList({ refs, empty = "No citation", excerpts = false }: { refs: CitationRef[]; empty?: string; excerpts?: boolean }) {
  if (!refs.length) return <span className="text-table text-tertiary">{empty}</span>;
  return (
    <ul className="flex flex-col gap-1.5">
      {refs.map((r, i) => (
        <li key={r.id} className="flex min-w-0 items-baseline gap-2 text-table">
          <span className="w-4 shrink-0 text-right text-tertiary tabular-nums">{i + 1}</span>
          <span className="min-w-0">
            <Citation packageItemId={r.package_item_id} locator={r.locator}>
              {r.label}
            </Citation>
            {excerpts && r.excerpt && <span className="mt-0.5 block text-pretty text-muted-foreground">&ldquo;{r.excerpt.length > 240 ? `${r.excerpt.slice(0, 238).trimEnd()}…` : r.excerpt}&rdquo;</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Walks a list with J and K; Enter opens (unless focus is on a button, link or control); Esc closes; / focuses find. Stands down while typing or in a dialog. */
export function rowKeys(
  e: KeyboardEvent,
  opts: { ids: string[]; active: string | null; open: string | null; move: (id: string) => void; openRow: (id: string | null) => void; find?: () => void },
): boolean {
  const { ids, active, open } = opts;
  if (e.key === "Escape" && open) {
    opts.openRow(null);
    return true;
  }
  const key = e.key.toLowerCase();
  if ((key === "j" || key === "k") && ids.length) {
    const i = active ? ids.indexOf(active) : -1;
    const next = ids[Math.max(0, Math.min(ids.length - 1, i < 0 ? 0 : i + (key === "j" ? 1 : -1)))];
    opts.move(next);
    document.querySelector(`[data-row="${next}"]`)?.scrollIntoView({ block: "nearest" });
    return true;
  }
  if (e.key === "Enter" && active && !activatable(e.target)) {
    opts.openRow(active);
    return true;
  }
  if (e.key === "/" && opts.find) {
    opts.find();
    return true;
  }
  return false;
}

/**
 * A row's name is a real link to the row opened (`?param=id`), so it can be copied
 * or opened in a new tab. A plain click opens it in place, as the row does; the row stays the one
 * tab stop, so the link is out of the tab order.
 */
export function RowLink({ param, id, onOpen, className, children }: { param: string; id: string; onOpen: () => void; className?: string; children: React.ReactNode }) {
  const search = useSearchParams();
  const next = new URLSearchParams(search?.toString());
  next.set(param, id);
  return (
    <a
      href={`?${next}`}
      tabIndex={-1}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        onOpen();
      }}
      className={className}
    >
      {children}
    </a>
  );
}
