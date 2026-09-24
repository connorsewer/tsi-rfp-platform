"use client";

import { X } from "lucide-react";
import { activatable } from "@/components/library/keys";
import { Citation } from "@/components/rfp/citation";
import type { CitationRef } from "@/lib/extract/requirements-view";

/**
 * package.md row sheet, docked under the table instead of over it, so the evidence panel
 * stays free for the citation the row points at. Esc and the close button dismiss it.
 */
export function Dock({ label, title, hint = "J and K move to the next row", onClose, children }: { label: string; title: React.ReactNode; hint?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <section aria-label={label} className="max-h-[58%] shrink-0 overflow-y-auto border-t-2 border-border-strong bg-surface">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-surface px-6 py-2">
        <h2 className="min-w-0 truncate text-[13px] font-semibold">{title}</h2>
        <span className="ml-auto hidden text-xs text-tertiary @min-[600px]:inline">{hint}</span>
        <button type="button" onClick={onClose} aria-label="Close" className="inline-grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-focus">
          <X aria-hidden className="size-4" />
        </button>
      </div>
      {children}
    </section>
  );
}

/** Numbered citations that open in the evidence panel; the excerpt shows under each when asked. */
export function CitationList({ refs, empty = "No citation", excerpts = false }: { refs: CitationRef[]; empty?: string; excerpts?: boolean }) {
  if (!refs.length) return <span className="text-[13px] text-tertiary">{empty}</span>;
  return (
    <ul className="flex flex-col gap-1.5">
      {refs.map((r, i) => (
        <li key={r.id} className="flex min-w-0 items-baseline gap-2 text-[13px]">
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
