"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { ShownTurn } from "./use-ask";
import { clearEvidenceCache } from "@/components/evidence/evidence-cache";

/**
 * Ask's footprint on the page. A row a press points at, or a row an act Ask ran changed,
 * lights once with the page's land fade (`animate-land`: the selection fill fading out). Pages mark
 * their rows with `data-row`. A land never takes focus, and it scrolls only when the person pressed
 * something (a citation, or Open or Show on a page), to the nearest edge. Under reduced motion there
 * is no fade, and while the step line shimmers a fade waits for it to stop, so the screen keeps its
 * one pulse.
 *
 * A row on another page waits here, in this tab's memory, never in the URL or storage, and lands
 * once when a page that marks it renders.
 *
 * A link can name a card instead of a row, by its heading's id (`/rfps/…/plan#tier-h`): the whole card
 * lights. A press on the page the person is on that names neither lights the page's main act, the card
 * marked `data-main-act`, or else the page's first card, so the press always shows where to look.
 */

/** How long a row has to mount after a navigation or a refresh (a long list, a page loading). */
export const MOUNT_MS = 1_500;
/** How long a page a press opened has to draw what it names before Ask says it isn't there. */
const ARRIVE_MS = 5_000;
/** A press that navigates lands on arrival or not at all, so a later visit never scrolls. */
const PRESS_MS = 10_000;
/** A row an act changed on another page lands the next time that page opens, within this. */
const KEEP_MS = 30 * 60_000;

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The first element matching on screen: the one drawn when a page draws it twice (a list and a table). */
const shownIn = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getClientRects().length > 0) ?? null;

/** The row a page marks with this id. */
export const rowOf = (id: string): HTMLElement | null => shownIn(`[data-row="${CSS.escape(id)}"]`);

/** A card a link names by its heading's id: only a card that heading labels, never any element that has the id. */
const cardOf = (id: string): HTMLElement | null => shownIn(`[aria-labelledby="${CSS.escape(id)}"]`);

/** A card Ask names by its title (D-330), as a spot `land` and `landAfter` take beside row and heading ids. */
const TITLED = "card:";
export const titledSpot = (title: string) => `${TITLED}${title}`;

/** A title as compared: letter case and spacing aside (as the eval's `navigated` check does). */
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** The heading a card shows: the first id it is labelled by. */
const headingOf = (card: HTMLElement) => document.getElementById((card.getAttribute("aria-labelledby") ?? "").split(/\s+/)[0])?.textContent?.trim() || null;

/** The card on screen whose heading reads the title, letter case and spacing aside. */
function cardTitled(title: string): HTMLElement | null {
  const want = plain(title);
  return [...document.querySelectorAll<HTMLElement>("#main section[aria-labelledby], #main div[aria-labelledby]")].find((el) => el.getClientRects().length > 0 && plain(headingOf(el)) === want) ?? null;
}

/** What a spot names on the page: a card by its title, or the row marked with the id, or the card whose heading has it. */
const spotOf = (spot: string) => (spot.startsWith(TITLED) ? cardTitled(spot.slice(TITLED.length)) : (rowOf(spot) ?? cardOf(spot)));


/** The card a press on this page would light, by its heading: the one a spot names, or with none, the page's main act. Null for a row or a card not shown. */
export function cardShown(spot: string | null): string | null {
  if (spot && rowOf(spot)) return null;
  const card = spot ? spotOf(spot) : shownIn("[data-main-act]");
  return card?.hasAttribute("aria-labelledby") ? headingOf(card) : null;
}

let shimmering = false;
let held: HTMLElement[] = [];

/** The step line shimmers while a turn runs: fades wait for it to stop, then play together. */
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

/** Ask is open as a sheet over the page's lower part (a phone): the full width, starting part way down. */
function askIsSheet(): boolean {
  const r = shownIn('aside[aria-label="Ask"]')?.getBoundingClientRect();
  return !!r && r.top > 0 && r.top < window.innerHeight && r.left < 1 && r.width >= window.innerWidth - 1;
}

/** The nearest ancestor that scrolls the page, else the window's own. */
function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY;
    if ((y === "auto" || y === "scroll") && p.scrollHeight > p.clientHeight) return p;
  }
  return document.documentElement;
}

/** Where the page's view starts: the scroller's top, under the bars its scroll padding keeps rows clear of (the RFP's tabs on a phone). */
function viewTop(scroller: HTMLElement): number {
  const top = scroller === document.documentElement ? 0 : Math.max(0, scroller.getBoundingClientRect().top);
  return top + (parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0);
}

/** Scrollers given room at their foot so their last card can rise above the sheet, and the padding each had before. */
const lifted = new Map<HTMLElement, string>();
let liftWatch = 0;

/** Gives a scroller `px` more room at its foot, taken off again once Ask is no longer a sheet. */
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

/**
 * Brings a row or card into view, to the nearest edge. With Ask a sheet over the page's lower part (a phone), the
 * nearest edge is behind the sheet, so it goes to the top of the page's view instead, above the sheet, with room
 * made at the page's foot when it is near the end.
 */
function scrollTo(el: HTMLElement) {
  const behavior = reduced() ? "auto" : "smooth";
  if (!askIsSheet()) return el.scrollIntoView({ block: "nearest", behavior });
  const scroller = scrollerOf(el);
  const by = el.getBoundingClientRect().top - viewTop(scroller) - 8;
  const room = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  if (by > room) lift(scroller, Math.ceil(by - room));
  scroller.scrollBy({ top: by, behavior });
}

/** Calls `then` with the row once it is on the page, looking each frame for a while; `missed` if it never comes. */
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

/** A press lights its row on this page: brought into view if it isn't, then the fade; `missed` if it never shows. */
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

/**
 * A press on the page the person is on that names no row or card: the page's main act (the first card shown
 * marked `data-main-act`), else the page's first card, the top of what the page shows under its header.
 */
export function landMain() {
  const el = shownIn("[data-main-act]") ?? shownIn("#main section[aria-labelledby]");
  if (!el) return;
  scrollTo(el);
  fade(el);
}

interface Slot {
  /** The page it lands on: that path exactly for a press, any page under it for an act. */
  path: string;
  exact: boolean;
  id: string;
  /** From a press: scroll to it. From an act: wait until the person scrolls to it. */
  scroll: boolean;
  until: number;
  /** From a press: what to say when the page opens without it. */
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
      // An act's row: the first time it is in view, with no scroll (Ask never moves the page without a press).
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
    // A page just opened may still be loading its data, so a press waits longer before it says the spot isn't there.
    s.scroll ? ARRIVE_MS : MOUNT_MS,
  );
  s.stop = () => {
    looking();
    seen?.disconnect();
    s.stop = undefined;
  };
}

/** The person is on this page now: rows waiting for it start looking, and rows waiting for another stop. */
function arrive(pathname: string) {
  const now = Date.now();
  for (const s of slots) if (s.until <= now || !on(s, pathname)) s.stop?.();
  slots = slots.filter((s) => s.until > now);
  for (const s of slots) if (on(s, pathname) && !s.stop) watch(s);
}

/** A press that navigates: its row lands when the page it goes to renders; `missed` if that page never shows it. */
export function landAfter(path: string, id: string, missed?: () => void) {
  const pathname = new URL(path, window.location.origin).pathname;
  slots = [...slots.filter((s) => !(s.scroll && s.id === id)), { path: pathname, exact: true, id, scroll: true, until: Date.now() + PRESS_MS, missed }];
  arrive(window.location.pathname);
}

/** What an act Ask ran in this turn changed: its row, and the pages it refreshed (`lands`, `opens`; lib/ask/acts.ts). */
export function landsIn(turn: Pick<ShownTurn, "parts">): Array<{ id: string; under: string }> {
  return turn.parts.flatMap((p) => {
    const o = (p as { output?: { ok?: unknown; lands?: unknown; opens?: unknown } }).output;
    return o?.ok === true && typeof o.lands === "string" && o.lands && typeof o.opens === "string" && o.opens.startsWith("/") ? [{ id: o.lands, under: o.opens }] : [];
  });
}

/**
 * Mounted once in the Ask panel. It holds the shimmer's pause for fades, and lights the rows the
 * acts of a turn changed once that turn settles: only turns seen running here, so opening an old
 * conversation lights nothing.
 */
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
    // A turn no longer shown (the pending stand-in renamed, another conversation) is let go.
    for (const id of ran.current) if (!turns.some((t) => t.turn_id === id)) ran.current.delete(id);
    if (added) arrive(window.location.pathname);
    // A turn may have written what the evidence panel shows; reading it again costs one request.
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
