"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { parseTour, TOUR_PARAM, TOUR_STEPS, tourHref } from "@/lib/tour/steps";
import { scrollBehavior } from "@/lib/shell/motion";

/** Set when someone finishes the tour, ends it, or hides its invitation on Today; starting it doesn't count. */
export const TOUR_SEEN_KEY = "tsi:tour-done";

function markSeen() {
  try {
    localStorage.setItem(TOUR_SEEN_KEY, "1");
  } catch {
    // Private windows can refuse storage; the tour still works.
  }
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const GAP = 12;
const EDGE = 16;
/** Room kept clear at the bottom for the act bar, so the card never covers Record or Skip. */
const ACT_BAR = 72;
const TOP_BAR = 56;

/** Where the card goes: below the anchor, above it, beside it, or docked out of the way. */
export function placeCard(anchor: Box | null, card: { width: number; height: number }, view: { width: number; height: number }): { top: number; left: number } {
  const clampX = (x: number) => Math.max(EDGE, Math.min(x, view.width - card.width - EDGE));
  const clampY = (y: number) => Math.max(TOP_BAR, Math.min(y, view.height - card.height - ACT_BAR));
  const phone = view.width < 640;
  if (anchor) {
    const bottom = anchor.top + anchor.height;
    const right = anchor.left + anchor.width;
    if (bottom + GAP + card.height <= view.height - ACT_BAR) return { top: bottom + GAP, left: clampX(anchor.left) };
    if (anchor.top - GAP - card.height >= TOP_BAR) return { top: anchor.top - GAP - card.height, left: clampX(anchor.left) };
    if (!phone && right + GAP + card.width <= view.width - EDGE) return { top: clampY(anchor.top), left: right + GAP };
    if (!phone && anchor.left - GAP - card.width >= EDGE) return { top: clampY(anchor.top), left: anchor.left - GAP - card.width };
  }
  // Nothing to sit beside: phones take the top, where it covers no action; desktops the bottom left.
  return phone ? { top: TOP_BAR, left: EDGE } : { top: view.height - card.height - ACT_BAR, left: EDGE };
}

const same = (a: Box | null, b: Box | null) => a === b || (!!a && !!b && a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height);

/** The anchor's box on screen, followed through scrolling, streaming and resizes. */
function useAnchor(selector: string | null): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useEffect(() => {
    if (!selector) return;
    let frame = 0;
    let last: Box | null = null;
    let scrolled = false;
    const tick = () => {
      const el = document.querySelector(selector);
      let next: Box | null = null;
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) next = { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
        if (next && !scrolled) {
          scrolled = true;
          // Off the bottom, or a stage tab scrolled out of a phone's stage bar.
          const offY = r.bottom < TOP_BAR || r.top > window.innerHeight - ACT_BAR;
          const offX = r.left < 0 || r.right > window.innerWidth;
          if (offY || offX) el.scrollIntoView({ block: offY ? "center" : "nearest", inline: offX ? "center" : "nearest", behavior: scrollBehavior() });
        }
      }
      if (!same(next, last)) {
        last = next;
        setBox(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      setBox(null);
    };
  }, [selector]);
  return selector ? box : null;
}

/**
 * Flow review Phase 3 (FX-05), anchored in audit 2 (SH-09, P7). One step per page: a ring on what
 * the step is about and the card beside it, clear of the act bar. It shows only while the URL
 * carries the tour, so following any other link ends it; X or Esc ends it for good.
 */
export function TourCard() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const tour = parseTour(params.get(TOUR_PARAM));
  const step = tour ? TOUR_STEPS[tour.step] : null;
  const anchor = useAnchor(step?.anchor ?? null);
  const cardRef = useRef<HTMLElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const end = useCallback(() => {
    markSeen();
    const q = new URLSearchParams(params.toString());
    q.delete(TOUR_PARAM);
    router.replace(`${pathname}${q.size ? `?${q}` : ""}`, { scroll: false });
  }, [params, pathname, router]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const place = () => setPos(placeCard(anchor, { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, tour?.step]);

  useEffect(() => {
    if (!tour) return;
    const onKey = (e: KeyboardEvent) => {
      // A dialog open on top of the page has Esc first.
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role=dialog]")) return;
      end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tour, end]);

  if (!tour || !step) return null;
  const last = tour.step === TOUR_STEPS.length - 1;
  const { rfpId } = tour;

  return (
    <>
      {anchor && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-40 rounded-md ring-2 ring-activity ring-offset-2 ring-offset-background transition-[top,left,width,height] duration-(--dur-3) ease-(--ease-out-ui)"
          style={{ top: anchor.top, left: anchor.left, width: anchor.width, height: anchor.height }}
        />
      )}
      <aside
        ref={cardRef}
        aria-label="Tour"
        style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}
        className="fixed z-40 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-overlay transition-[top,left] duration-(--dur-3) ease-(--ease-out-ui) max-sm:gap-1.5 max-sm:p-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-meta text-muted-foreground tabular-nums">
            Tour · {tour.step + 1} of {TOUR_STEPS.length}
          </span>
          <button type="button" onClick={end} aria-label="End the tour" className="-m-1.5 inline-grid size-7 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
            <X aria-hidden className="size-3.5" />
          </button>
        </div>
        <h2 className="text-body font-semibold">{step.title}</h2>
        <p className="text-table text-pretty text-muted-foreground">{step.body}</p>
        <div aria-hidden className="flex gap-1 pt-1">
          {TOUR_STEPS.map((t, i) => (
            <span key={t.title} className={i <= tour.step ? "h-0.5 flex-1 rounded-full bg-foreground" : "h-0.5 flex-1 rounded-full bg-border"} />
          ))}
        </div>
        <div className="flex items-center justify-between pt-1">
          {tour.step > 0 ? (
            <Link href={tourHref(tour.step - 1, rfpId)} className="inline-flex items-center gap-1 rounded-xs text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
              <ArrowLeft aria-hidden className="size-3.5" />
              Back
            </Link>
          ) : (
            <span />
          )}
          {last ? (
            <Link href="/today" onClick={markSeen} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-table font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring">
              Finish
            </Link>
          ) : (
            <Link href={tourHref(tour.step + 1, rfpId)} className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-table font-medium text-primary-foreground outline-none hover:bg-primary/90 focus-visible:focus-ring">
              Next: {TOUR_STEPS[tour.step + 1].title}
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          )}
        </div>
      </aside>
    </>
  );
}
