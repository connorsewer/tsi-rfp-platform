"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import type { ShownTurn } from "./use-ask";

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
const MOUNT_MS = 1_500;
/** A press that navigates lands on arrival or not at all, so a later visit never scrolls. */
const PRESS_MS = 10_000;
/** A row an act changed on another page lands the next time that page opens, within this. */
const KEEP_MS = 30 * 60_000;

const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The row a page marks with this id: the one drawn on screen when a page draws it twice (a list and a table). */
export function rowOf(id: string): HTMLElement | null {
  return [...document.querySelectorAll<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)].find((el) => el.getClientRects().length > 0) ?? null;
}

/** A card a link names by its heading's id: the card the heading labels, else the element itself. */
function cardOf(id: string): HTMLElement | null {
  const el = document.getElementById(id);
  if (!el || !el.getClientRects().length) return null;
  return el.closest<HTMLElement>(`[aria-labelledby="${CSS.escape(id)}"]`) ?? el;
}

/** What an id names on the page: the row marked with it, or the card whose heading has it. */
const spotOf = (id: string) => rowOf(id) ?? cardOf(id);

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

const scrollTo = (el: HTMLElement) => el.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });

/** Calls `then` with the row once it is on the page, looking each frame for a while; `missed` if it never comes. */
function whenMounted(id: string, then: (el: HTMLElement) => void, missed: () => void = () => {}): () => void {
  const until = performance.now() + MOUNT_MS;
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

/** A press lights its row on this page: brought into view if it isn't, then the fade. */
export function land(id: string) {
  whenMounted(id, (el) => {
    scrollTo(el);
    fade(el);
  });
}

const shownIn = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.getClientRects().length > 0);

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
    () => (s.stop = undefined),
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

/** A press that navigates: its row lands when the page it goes to renders. */
export function landAfter(path: string, id: string) {
  const pathname = new URL(path, window.location.origin).pathname;
  slots = [...slots.filter((s) => !(s.scroll && s.id === id)), { path: pathname, exact: true, id, scroll: true, until: Date.now() + PRESS_MS }];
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
    for (const t of turns) {
      if (t.status === "running") {
        ran.current.add(t.turn_id);
        continue;
      }
      if (!ran.current.delete(t.turn_id)) continue;
      for (const { id, under } of landsIn(t)) {
        slots = [...slots.filter((s) => s.scroll || s.id !== id), { path: under, exact: false, id, scroll: false, until: Date.now() + KEEP_MS }];
        added = true;
      }
    }
    // A turn no longer shown (the pending stand-in renamed, another conversation) is let go.
    for (const id of ran.current) if (!turns.some((t) => t.turn_id === id)) ran.current.delete(id);
    if (added) arrive(window.location.pathname);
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
