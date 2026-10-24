"use client";

import { X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef } from "react";
import { activatable } from "@/components/library/keys";
import { Citation } from "@/components/rfp/citation";
import type { CitationRef } from "@/lib/extract/requirements-view";

/**
 * package.md row sheet, docked under the table instead of over it, so the evidence panel
 * stays free for the citation the row points at. Esc and the close button dismiss it. On a phone,
 * where the whole page scrolls, it holds to the foot of the screen instead. That test is the
 * viewport, not the pane: a desktop table pane narrowed by the source pane still scrolls on its own.
 *
 * Focus (D-100 rule 4): opening a row moves focus to the dock's heading, so Tab
 * reaches the row's form next; J and K still move rows. Closing returns focus to the row.
 */
export function Dock({
  label,
  title,
  hint = "J and K move to the next row",
  rowId,
  onClose,
  children,
}: {
  label: string;
  title: React.ReactNode;
  hint?: string;
  /** The open row's `data-row`: focus comes here on open and goes back to the row on close. */
  rowId?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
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
  return (
    <section ref={section} data-dock aria-label={label} className="max-h-[58%] shrink-0 overflow-y-auto border-t-2 border-border-strong bg-surface max-sm:sticky max-sm:bottom-0 max-sm:z-20 max-sm:max-h-[60dvh]">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface px-6 py-2">
        <h2 ref={heading} tabIndex={-1} className="min-w-0 truncate text-table font-semibold outline-none">
          {title}
        </h2>
        <span className="ml-auto hidden text-meta text-tertiary @xl:inline">{hint}</span>
        <button type="button" onClick={onClose} aria-label="Close" className="inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover focus-visible:focus-ring">
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {children}
    </section>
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
