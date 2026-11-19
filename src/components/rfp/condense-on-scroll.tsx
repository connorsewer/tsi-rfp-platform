"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Once the work under the RFP header scrolls, the header folds to its name row, so
 * Draft shows answers instead of 250 px of frame. It opens again when that pane is back at the
 * top. Phones are left alone: there the whole frame scrolls and the header already scrolls away.
 * Folding only when the pane has room to spare keeps a short page from folding and unfolding as
 * its own height changes.
 *
 * D-294: while the header is folded the root carries `data-rfp-tucked`, so the top bar's crumb names the RFP
 * (breadcrumb.tsx) at every width, as it does on a phone once the name scrolls away (title-handoff.tsx).
 */
/**
 * Scrolls a pane by code, such as the page beside a list turning to the open row's words, without folding or opening
 * the RFP header: only a person's scroll moves it. The pane is marked until its scroll ends (or 1.5 s, where a browser
 * sends no scrollend), and the header passes over scrolls from a marked pane.
 */
export function scrollByCode(pane: HTMLElement | null, run: () => void) {
  if (!pane) return run();
  pane.setAttribute("data-scrolled-by-code", "");
  let done = 0;
  const end = () => {
    window.clearTimeout(done);
    pane.removeEventListener("scrollend", end);
    pane.removeAttribute("data-scrolled-by-code");
  };
  pane.addEventListener("scrollend", end);
  done = window.setTimeout(end, 1_500);
  run();
}

export function CondenseOnScroll({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [condensed, setCondensed] = useState(false);
  useEffect(() => {
    const frame = ref.current?.parentElement;
    if (!frame) return;
    // D-331: the header never folds or opens between a press and its release. It moves everything under it 56 px, so a
    // release would land on something else and the press would be lost. A change asked for during a press waits for the
    // release, and comes after its click.
    let pressing = false;
    let held: boolean | null = null;
    // What the header was last asked to be, drawn, held or not yet drawn.
    let asked = false;
    const fold = (to: boolean) => {
      asked = to;
      if (pressing) held = to;
      else setCondensed(to);
    };
    const onScroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || el === frame || el.closest("[data-scrolled-by-code]")) return;
      if (el.scrollTop <= 4) fold(false);
      else if (el.scrollTop > 32 && el.scrollHeight - el.clientHeight > 200) fold(true);
    };
    let later = 0;
    const onDown = () => {
      pressing = true;
      // A second press before the last one's change is drawn (a double click) holds that change too.
      window.clearTimeout(later);
      // A fold asked for just before the press may not be drawn yet: keep the header as the person sees it, and make
      // the change after the release.
      const drawn = !!ref.current?.hasAttribute("data-condensed");
      held = asked === drawn ? null : asked;
      setCondensed(drawn);
    };
    const onUp = () => {
      if (!pressing) return;
      pressing = false;
      const to = held;
      held = null;
      if (to !== null) later = window.setTimeout(() => setCondensed(to));
    };
    frame.addEventListener("scroll", onScroll, { capture: true, passive: true });
    frame.addEventListener("pointerdown", onDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onUp, { capture: true, passive: true });
    window.addEventListener("pointercancel", onUp, { capture: true, passive: true });
    // A release the page never hears (the window loses focus, the tab is hidden) must not leave the header stuck.
    const onHide = () => document.visibilityState === "hidden" && onUp();
    window.addEventListener("blur", onUp);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      frame.removeEventListener("scroll", onScroll, { capture: true });
      frame.removeEventListener("pointerdown", onDown, { capture: true });
      window.removeEventListener("pointerup", onUp, { capture: true });
      window.removeEventListener("pointercancel", onUp, { capture: true });
      window.removeEventListener("blur", onUp);
      document.removeEventListener("visibilitychange", onHide);
      window.clearTimeout(later);
    };
  }, []);
  useEffect(() => {
    // The header folds only from the @xl container width (36rem); below it a pane's scroll leaves the name in place.
    const root = document.documentElement;
    const el = ref.current;
    const sync = () => root.toggleAttribute("data-rfp-tucked", condensed && (el?.clientWidth ?? 0) >= 576);
    sync();
    // A pane resized while the header is folded re-checks the width, so the crumb never keeps a stale name.
    const watch = el && condensed ? new ResizeObserver(sync) : null;
    if (el) watch?.observe(el);
    return () => {
      watch?.disconnect();
      root.removeAttribute("data-rfp-tucked");
    };
  }, [condensed]);
  return (
    <div ref={ref} data-condensed={condensed || undefined} className={cn("group/head", className)}>
      {children}
    </div>
  );
}
