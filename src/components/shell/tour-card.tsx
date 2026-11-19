"use client";

import { ArrowLeft, ArrowRight, Check, CornerDownRight, X } from "lucide-react";
import Link from "@/components/ui/link";
import { buttonVariants } from "@/components/ui/button";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { chapter, chaptersFor, parseTour, walksSample, TOUR_PARAM, tourHref, tourValue } from "@/lib/tour/steps";
import { practiceProgressAction, tourEndedAction, tourSeenAction } from "@/app/onboarding-actions";
import { useShellState } from "./shell-state";
import { scrollBehavior } from "@/lib/shell/motion";
import { useKeys } from "./keymap";
import { cn } from "@/lib/utils";
import { usePlatformKeys } from "@/components/tsi/kbd-hint";

/** Before D-131 the browser kept whether the tour was done; the account keeps it now. Today reads the old flag once. */
export const TOUR_SEEN_KEY = "tsi:tour-done";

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
      // The first match on screen: a control can have a phone twin that is hidden on a desktop.
      const el = [...document.querySelectorAll(selector)].find((x) => {
        const r = x.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      let next: Box | null = null;
      if (el) {
        const r = el.getBoundingClientRect();
        next = { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) };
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
 * In chapters with a spotlight since D-131. One step per page: the page dims around what the step is about and the card sits beside
 * it, clear of the act bar. It shows only while the URL carries the tour, so following any other
 * link ends it; X or Esc ends it and keeps the place, so "Take the tour" picks up there.
 */
export function TourCard() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const { onboarding } = useShellState();
  const keys = usePlatformKeys();
  const tour = parseTour(params.get(TOUR_PARAM));
  const ch = tour ? chapter(tour.chapter)! : null;
  const step = tour && ch ? ch.steps[tour.step] : null;
  const value = tour ? tourValue(tour) : null;
  const anchor = useAnchor(step?.anchor ?? null);
  const cardRef = useRef<HTMLElement>(null);
  const nextRef = useRef<HTMLAnchorElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Practice (D-132): whether the act this card asks for is done yet. It checks while the card is up.
  const task = step?.task ?? null;
  const practiceRfp = tour?.chapter === "practice" ? tour.rfpId : null;
  const [done, setDone] = useState<Partial<Record<string, boolean>>>({});
  useEffect(() => {
    if (!practiceRfp || !task) return;
    let live = true;
    let t: number | undefined;
    // The next check waits for the last one to land (D-467).
    const check = async () => {
      const p = await practiceProgressAction(practiceRfp).catch(() => null);
      if (!live) return;
      if (p) setDone(p);
      t = window.setTimeout(check, 2500);
    };
    void check();
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [practiceRfp, task]);

  // Remember the place, so leaving and coming back picks up here.
  useEffect(() => {
    if (value) void tourSeenAction(value);
  }, [value]);

  // Each card takes focus on its Next, so Enter or the arrows carry on and a screen reader reads the step.
  // A hidden card can't take focus, so this waits until the card has a place.
  const placed = !!pos;
  useEffect(() => {
    if (value && placed) nextRef.current?.focus({ preventScroll: true });
  }, [value, placed]);

  const end = () => {
    if (value) void tourEndedAction(value, false);
    const q = new URLSearchParams(params.toString());
    q.delete(TOUR_PARAM);
    router.replace(`${pathname}${q.size ? `?${q}` : ""}`, { scroll: false });
  };

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const place = () => setPos(placeCard(anchor, { width: card.offsetWidth, height: card.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, value]);

  const last = !!tour && !!ch && tour.step === ch.steps.length - 1;
  const back = tour && tour.step > 0 ? tourHref({ ...tour, step: tour.step - 1 }) : null;
  const forward = tour && !last ? tourHref({ ...tour, step: tour.step + 1 }) : null;
  // After a chapter's last card, the next chapter this person hasn't finished, if it needs no RFP or has this one.
  const nextChapter =
    tour && last
      ? chaptersFor(onboarding.role).filter(walksSample).find((c) => c.key !== tour.chapter && !onboarding.chaptersDone.includes(c.key) && (!c.rfp || (tour.rfpId && tour.chapter !== "practice")))
      : undefined;

  useKeys([{ keys: "escape", moves: true, label: "End the tour", enabled: !!tour, run: end }], { layer: "global", group: "Everywhere" });
  useKeys(
    [
      { keys: "arrowright", moves: true, label: "Next tour card", enabled: !!forward, run: () => void (forward && router.push(forward)) },
      { keys: "arrowleft", moves: true, label: "Previous tour card", enabled: !!back, run: () => void (back && router.push(back)) },
    ],
    { within: cardRef, group: "Tour" },
  );

  if (!tour || !step || !ch) return null;
  const finish = () => void tourEndedAction(tourValue(tour), true);

  return (
    <>
      {anchor && (
        <div
          aria-hidden
          // A card that asks for an act leaves the page undimmed: the person has work to do on it.
          className={cn("pointer-events-none fixed z-40 rounded-md ring-2", !task && "shadow-[0_0_0_100vmax_var(--tour-dim)]", "ring-activity ring-offset-2 ring-offset-background transition-[top,left,width,height] duration-(--dur-3) ease-(--ease-out-ui)")}
          style={{ top: anchor.top, left: anchor.left, width: anchor.width, height: anchor.height }}
        />
      )}
      {/* Screen readers hear each step once, as it arrives: its place, title and words. The card itself
          isn't live, so its buttons and the task line changing don't re-read it. Empty until placed, so
          the first step is announced as it appears. */}
      <p role="status" aria-atomic className="sr-only">
        {placed ? `${ch.title}, ${tour.step + 1} of ${ch.steps.length}. ${step.title}. ${keys(step.body)}${step.next ? ` To move on: ${step.next}.` : ""}` : ""}
      </p>
      <aside
        ref={cardRef}
        aria-label="Tour"
        style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden", top: 0, left: 0 }}
        className={cn(
          "fixed z-40 flex w-[340px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-overlay transition-[top,left] duration-(--dur-3) ease-(--ease-out-ui) max-sm:gap-1.5 max-sm:p-3",
          // D-173: the card settles in once it has a place; later steps glide there instead.
          placed && "animate-in fade-in-0 zoom-in-[0.97] motion-reduce:zoom-in-100",
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="min-w-0 truncate text-meta text-muted-foreground tabular-nums">
            {ch.title} · {tour.step + 1} of {ch.steps.length}
          </span>
          <button type="button" onClick={end} aria-label="End the tour" className="relative -m-1.5 inline-grid size-7 shrink-0 pointer-coarse:after:absolute pointer-coarse:after:-inset-2 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
            <X aria-hidden className="size-3.5" />
          </button>
        </div>
        <h2 key={`t${value}`} className="text-body font-semibold animate-in fade-in-0 duration-(--dur-2)">{step.title}</h2>
        <p className="text-table text-pretty text-muted-foreground">{keys(step.body)}</p>
        {/* D-173: what moves the work on from here, in the button's own words. */}
        {step.next && (
          <p className="flex items-start gap-1.5 text-table">
            <CornerDownRight aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span>
              <span className="text-muted-foreground">To move on: </span>
              {step.next}
            </span>
          </p>
        )}
        {task && (
          <p role="status" className="flex items-center gap-2 rounded-sm bg-surface-subtle px-2 py-1.5 text-table">
            <span
              aria-hidden
              className={done[task.key] ? "inline-grid size-4 shrink-0 place-items-center rounded-full bg-foreground text-background" : "size-4 shrink-0 rounded-full border border-border-strong"}
            >
              {done[task.key] && <Check className="size-3" strokeWidth={3} />}
            </span>
            <span className={done[task.key] ? "text-muted-foreground" : undefined}>
              {done[task.key] ? "Done: " : "Your turn: "}
              {task.label}
            </span>
          </p>
        )}
        <div aria-hidden className="flex gap-1 pt-1">
          {ch.steps.map((t, i) => (
            <span key={t.title + i} className={i <= tour.step ? "h-0.5 flex-1 rounded-full bg-foreground" : "h-0.5 flex-1 rounded-full bg-border"} />
          ))}
        </div>
        <div className="flex items-center justify-between gap-3 pt-1">
          {back ? (
            <Link href={back} className="inline-flex items-center gap-1 rounded-xs text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
              <ArrowLeft aria-hidden className="size-3.5" />
              Back
            </Link>
          ) : last && nextChapter ? (
            <Link href="/today" onClick={finish} className="rounded-xs text-table text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
              Done for now
            </Link>
          ) : (
            <span />
          )}
          {forward ? (
            <Link ref={nextRef} href={forward} className={buttonVariants()}>
              Next: {ch.steps[tour.step + 1].title}
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          ) : nextChapter ? (
            <Link ref={nextRef} href={tourHref({ chapter: nextChapter.key, step: 0, rfpId: nextChapter.rfp ? tour.rfpId : null })} onClick={finish} className={buttonVariants()}>
              Next: {nextChapter.title}
              <ArrowRight aria-hidden className="size-3.5" />
            </Link>
          ) : (
            <Link ref={nextRef} href="/today" onClick={finish} className={buttonVariants()}>
              Finish
            </Link>
          )}
        </div>
      </aside>
    </>
  );
}
