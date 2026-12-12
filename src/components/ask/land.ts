"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { ShownTurn } from "./use-ask";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";

/**
 * Ask's footprint on the page: a row a press points at, or one an act changed, lights once (`animate-land`). Pages mark
 * rows with `data-row`. A land never takes focus and scrolls only after a press. A row on another page waits in this
 * tab's memory, never the URL or storage. With no row or card named, a press lights the page's `data-main-act` card.
 */

export const MOUNT_MS = 1_500;
const ARRIVE_MS = 5_000;
/** A press that navigates lands on arrival or not at all, so a later visit never scrolls. */
const PRESS_MS = 10_000;
const KEEP_MS = 30 * 60_000;

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The one drawn when a page draws it twice (a list and a table). */
const shownIn = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getClientRects().length > 0) ?? null;

export const rowOf = (id: string): HTMLElement | null => shownIn(`[data-row="${CSS.escape(id)}"]`);

/** Only a card that heading labels, never any element that has the id. */
const cardOf = (id: string): HTMLElement | null => shownIn(`[aria-labelledby="${CSS.escape(id)}"]`);

/** D-330. */
const TITLED = "card:";
export const titledSpot = (title: string) => `${TITLED}${title}`;

/** As the eval's `navigated` check compares. */
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

const headingOf = (card: HTMLElement) => document.getElementById((card.getAttribute("aria-labelledby") ?? "").split(/\s+/)[0])?.textContent?.trim() || null;

function cardTitled(title: string): HTMLElement | null {
  const want = plain(title);
  return [...document.querySelectorAll<HTMLElement>("#main section[aria-labelledby], #main div[aria-labelledby]")].find((el) => el.getClientRects().length > 0 && plain(headingOf(el)) === want) ?? null;
}

const spotOf = (spot: string) => (spot.startsWith(TITLED) ? cardTitled(spot.slice(TITLED.length)) : (rowOf(spot) ?? cardOf(spot)));


export function cardShown(spot: string | null): string | null {
  if (spot && rowOf(spot)) return null;
  const card = spot ? spotOf(spot) : shownIn("[data-main-act]");
  return card?.hasAttribute("aria-labelledby") ? headingOf(card) : null;
}

let shimmering = false;
let held: HTMLElement[] = [];

/** Fades wait for the step line's shimmer to stop, then play together. */
export function setShimmering(on: boolean) {
  shimmering = on;
  if (on || !held.length) return;
  const rows = held;
  held = [];
  requestAnimationFrame(() => rows.forEach(fade));
}

function fade(el: HTMLElement) {
  if (reduced() || !el.isConnected) return;
  if (shimmering) {
    if (!held.includes(el)) held.push(el);
    return;
  }
  el.classList.remove("animate-land");
  // Read layout once so the class going back on plays the fade from its start.
  void el.offsetWidth;
  el.classList.add("animate-land");
  el.addEventListener("animationend", () => el.classList.remove("animate-land"), { once: true });
}

/** A phone: Ask is a sheet over the page's lower part. */
function askIsSheet(): boolean {
  const r = shownIn('aside[aria-label="Ask"]')?.getBoundingClientRect();
  return !!r && r.top > 0 && r.top < window.innerHeight && r.left < 1 && r.width >= window.innerWidth - 1;
}

function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.documentElement;
}

/** Under the bars its scroll padding keeps rows clear of (the RFP's tabs on a phone). */
function viewTop(scroller: HTMLElement): number {
  const top = scroller === document.documentElement ? 0 : Math.max(0, scroller.getBoundingClientRect().top);
  return top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
}

const lifted = new Map<HTMLElement, string>();
let liftWatch = 0;

/** Taken off again once Ask is no longer a sheet. */
function lift(scroller: HTMLElement, px: number) {
  const pad = scroller === document.documentElement ? document.body : scroller;
  if (!lifted.has(pad)) lifted.set(pad, pad.style.paddingBottom);
  pad.style.paddingBottom = `${parseFloat(getComputedStyle(pad).paddingBottom) + px}px`;
  if (liftWatch) return;
  liftWatch = window.setInterval(() => {
    if (askIsSheet()) return;
    for (const [el, was] of lifted) el.style.paddingBottom = was;
    lifted.clear();
    window.clearInterval(liftWatch);
    liftWatch = 0;
  }, 500);
}

/** To the nearest edge; under a phone sheet, to the top of the view instead, with room made at the foot. */
function scrollTo(el: HTMLElement) {
  const behavior = reduced() ? "auto" : "smooth";
  if (!askIsSheet()) return el.scrollIntoView({ block: "nearest", behavior });
  const scroller = scrollerOf(el);
  const by = el.getBoundingClientRect().top - viewTop(scroller) - 8;
  const room = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  if (by > room) lift(scroller, Math.ceil(by - room));
  scroller.scrollBy({ top: by, behavior });
}

function whenMounted(id: string, then: (el: HTMLElement) => void, missed: () => void = () => {}, ms = MOUNT_MS): () => void {
  const until = performance.now() + ms;
  let frame = 0;
  const look = () => {
    const el = spotOf(id);
    if (el) return then(el);
    if (performance.now() < until) frame = requestAnimationFrame(look);
    else missed();
  };
  look();
  return () => cancelAnimationFrame(frame);
}

export function land(id: string, missed?: () => void) {
  whenMounted(
    id,
    (el) => {
      scrollTo(el);
      fade(el);
    },
    missed,
  );
}

export function landMain() {
  const el = shownIn("[data-main-act]") ?? shownIn("#main section[aria-labelledby]");
  if (!el) return;
  scrollTo(el);
  fade(el);
}

interface Slot {
  /** That path exactly for a press, any page under it for an act. */
  path: string;
  exact: boolean;
  id: string;
  /** From an act: wait until the person scrolls to it. */
  scroll: boolean;
  until: number;
  missed?: () => void;
  stop?: () => void;
}

let slots: Slot[] = [];

const on = (s: Slot, pathname: string) => (s.exact ? pathname === s.path : pathname === s.path || pathname.startsWith(`${s.path}/`));

function landed(s: Slot) {
  slots = slots.filter((x) => x !== s);
}

function watch(s: Slot) {
  let seen: IntersectionObserver | null = null;
  const looking = whenMounted(
    s.id,
    (el) => {
      if (s.scroll) {
        landed(s);
        scrollTo(el);
        return fade(el);
      }
      // No scroll: Ask never moves the page without a press.
      seen = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen?.disconnect();
        landed(s);
        fade(el);
      });
      seen.observe(el);
    },
    () => {
      s.stop = undefined;
      if (!s.scroll) return;
      landed(s);
      s.missed?.();
    },
    // A page just opened may still be loading its data.
    s.scroll ? ARRIVE_MS : MOUNT_MS,
  );
  s.stop = () => {
    looking();
    seen?.disconnect();
    s.stop = undefined;
  };
}

function arrive(pathname: string) {
  const now = Date.now();
  for (const s of slots) if (s.until <= now || !on(s, pathname)) s.stop?.();
  slots = slots.filter((s) => s.until > now);
  for (const s of slots) if (on(s, pathname) && !s.stop) watch(s);
}

export function landAfter(path: string, id: string, missed?: () => void) {
  const pathname = new URL(path, window.location.origin).pathname;
  slots = [...slots.filter((s) => !(s.scroll && s.id === id)), { path: pathname, exact: true, id, scroll: true, until: Date.now() + PRESS_MS, missed }];
  arrive(window.location.pathname);
}

/** `lands`, `opens`; lib/ask/acts.ts. */
export function landsIn(turn: Pick<ShownTurn, "parts">): Array<{ id: string; under: string }> {
  return turn.parts.flatMap((p) => {
    const o = (p as { output?: { ok?: unknown; lands?: unknown; opens?: unknown } }).output;
    return o?.ok === true && typeof o.lands === "string" && o.lands && typeof o.opens === "string" && o.opens.startsWith("/") ? [{ id: o.lands, under: o.opens }] : [];
  });
}

/** Mounted once in the Ask panel. Lights only turns seen running here, so opening an old conversation lights nothing. */
export function Landing({ turns, running }: { turns: readonly ShownTurn[]; running: boolean }) {
  const pathname = usePathname();
  const ran = useRef(new Set<string>());

  useEffect(() => setShimmering(running), [running]);
  useEffect(() => () => setShimmering(false), []);

  useEffect(() => {
    let added = false;
    let settled = false;
    for (const t of turns) {
      if (t.status === "running") {
        ran.current.add(t.turn_id);
        continue;
      }
      if (!ran.current.delete(t.turn_id)) continue;
      settled = true;
      for (const { id, under } of landsIn(t)) {
        slots = [...slots.filter((s) => s.scroll || s.id !== id), { path: under, exact: false, id, scroll: false, until: Date.now() + KEEP_MS }];
        added = true;
      }
    }
    for (const id of ran.current) if (!turns.some((t) => t.turn_id === id)) ran.current.delete(id);
    if (added) arrive(window.location.pathname);
    if (settled) clearEvidenceCache();
  }, [turns]);

  useEffect(() => arrive(pathname), [pathname]);
  useEffect(
    () => () => {
      for (const s of slots) s.stop?.();
    },
    [],
  );
  return null;
}
