"use client";

import { X } from "lucide-react";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import type { InsightsPanel as Panel, PanelRow } from "@/lib/insights/panel";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { TextLink } from "@/components/tsi/text-link";
import { useDragSheet } from "@/components/tsi/drag-sheet";
import { usePhone } from "@/components/tsi/use-phone";

/** Set when a row on this page opened the panel, so closing it goes Back rather than adding a step. */
const PRESSED = "insights-panel-pressed";

/** A bar row that opens the panel: a link to `?open=`, noted so the panel's close can go Back to where it was. */
export function OpenLink({ openKey, ...props }: React.ComponentProps<typeof Link> & { openKey: string }) {
  return (
    <Link
      {...props}
      scroll={false}
      aria-haspopup="dialog"
      data-open-key={openKey}
      onClick={() => {
        try {
          sessionStorage.setItem(PRESSED, openKey);
        } catch {}
      }}
    />
  );
}

/**
 * Insights › the panel a pressed bar opens (D-327 part c): a sheet from the right, a bottom sheet with a drag
 * handle on a phone. The card's name, then the bar, then its count and what it is counted by; then what the bar
 * counts. The URL holds it, so Back closes it; Escape and Close go Back too when a row here opened it. Focus
 * goes back to that row.
 */
export function InsightsPanel({ panel, closeHref, clearHref }: { panel: Panel; closeHref: string; /** Set while a filter is: Clear filters, under the no-match sentence. */ clearHref: string | null }) {
  const router = useRouter();
  const phone = usePhone();
  const close = () => {
    let pressed: string | null = null;
    try {
      pressed = sessionStorage.getItem(PRESSED);
      sessionStorage.removeItem(PRESSED);
    } catch {}
    if (pressed === panel.key) router.back();
    else router.replace(closeHref, { scroll: false });
  };
  const drag = useDragSheet({ onDown: close });
  // The panel opens on its words, not on Close: the person reads first, and Tab reaches Close next.
  const head = useRef<HTMLDivElement>(null);
  // Leaving by any road (Back, Escape, Close), the row that opened it takes focus again.
  useEffect(() => {
    const key = panel.key;
    return () => {
      try {
        sessionStorage.removeItem(PRESSED);
      } catch {}
      requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-open-key="${CSS.escape(key)}"]`)?.focus());
    };
  }, [panel.key]);

  const header = (
    <>
      <p className="text-meta text-muted-foreground">{panel.card}</p>
      <SheetTitle className="text-pretty">{panel.title}</SheetTitle>
      <SheetDescription className="text-meta">
        {panel.count_line && <span className="block font-semibold text-foreground">{panel.count_line}</span>}
        <span className="block">{panel.counted}.</span>
      </SheetDescription>
    </>
  );
  return (
    <Sheet open onOpenChange={(o) => !o && close()}>
      <SheetContent
        side={phone ? "bottom" : "right"}
        showCloseButton={false}
        style={phone ? drag.style : undefined}
        className={phone ? "max-h-[85dvh] gap-0" : "gap-0"}
        aria-label={`${panel.card}: ${panel.title}`}
        initialFocus={head}
      >
        <div {...(phone ? drag.handle : {})} className="flex shrink-0 items-start gap-2 border-b border-border py-3 pr-2 pl-4 touch-none">
          {phone && <span aria-hidden className="absolute top-2 left-1/2 block h-1 w-9 -translate-x-1/2 rounded-full bg-border-strong" />}
          <div ref={head} tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-0.5 pt-2 outline-none">
            {header}
          </div>
          <SheetClose aria-label="Close" className="inline-grid size-11 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring">
            <X aria-hidden className="size-4" />
          </SheetClose>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-2">
          {panel.total === 0 ? (
            <div className="flex flex-col gap-2 py-4">
              {/* A filter that leaves nothing says so with the way back; with none set, a stale row just has nothing. */}
              <p className="text-body">{clearHref ? "No RFPs match this filter." : "Nothing is listed for this row."}</p>
              {clearHref && (
                <TextLink href={clearHref} scroll={false} className="self-start text-control">
                  Clear filters
                </TextLink>
              )}
            </div>
          ) : panel.grouped ? (
            <Grouped rows={panel.rows} />
          ) : (
            <ul aria-label={panel.title} className="flex flex-col">
              {panel.rows.map((r, i) => (
                <li key={`${r.rfp_id}-${i}`} className="flex flex-col gap-0.5 border-b border-divider py-2.5 last:border-b-0">
                  <RfpName row={r} />
                  <span className="text-meta text-muted-foreground">{r.note}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {(panel.total > panel.rows.length || panel.see_all) && (
          <div className="flex shrink-0 flex-col gap-1 border-t border-border px-4 py-3">
            {panel.total > panel.rows.length && (
              <p className="text-meta text-muted-foreground">
                Showing {panel.rows.length} of {panel.total}.
              </p>
            )}
            {panel.see_all && (
              <TextLink href={panel.see_all.href} className="self-start text-control">
                {panel.see_all.words}
              </TextLink>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function RfpName({ row }: { row: PanelRow }) {
  return row.rfp_id ? (
    <Link href={`/rfps/${row.rfp_id}`} className="self-start rounded-xs text-table font-medium outline-none hover:underline focus-visible:focus-ring pointer-coarse:min-h-11 pointer-coarse:content-center">
      {row.rfp}
    </Link>
  ) : (
    <span className="text-table font-medium">{row.rfp}</span>
  );
}

/** Open work: each RFP's name once, its waiting items under it (Design MUST 7). */
function Grouped({ rows }: { rows: PanelRow[] }) {
  const groups: PanelRow[][] = [];
  for (const r of rows) {
    const last = groups.at(-1);
    if (last && last[0].rfp_id === r.rfp_id) last.push(r);
    else groups.push([r]);
  }
  return (
    <ul className="flex flex-col">
      {groups.map((g, i) => (
        <li key={`${g[0].rfp_id}-${i}`} className="flex flex-col gap-1 border-b border-divider py-2.5 last:border-b-0">
          <RfpName row={g[0]} />
          <ul className="flex flex-col gap-0.5">
            {g.map((r, j) => (
              <li key={j} className="text-meta text-muted-foreground">
                {r.note}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
