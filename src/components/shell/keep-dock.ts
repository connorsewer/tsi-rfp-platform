/**
 * DESIGN.md Ask "Ask follows the person". While Ask is open, a move to another page of the app
 * keeps it open. The URL stays the source of truth: the page the person lands on gets `ask` and
 * `askv` back by a replace (never a push), so Back goes to the page before, and a pasted link
 * opens the same conversation. Back and Forward follow history as they always have, so Back to a
 * page without Ask closes it. Esc, ⌘J and the close control close it on the page it's on.
 *
 * It follows every move, however it was made (a link, a row, a breadcrumb, the palette, a key),
 * without taking over a single click: Next's links navigate as they always do, with their own
 * replace and scroll, and the unsaved-changes guard still asks first. For the moment between
 * landing and the replace, the shell holds the conversation it had (`DockSeen.ask`), so the panel
 * neither closes nor reloads.
 *
 * Never carried: the paths below (a file, a Word copy, an /api path, sign-in, a welcome or review
 * link). Links that leave the app and downloads never change the app's URL, so there is nothing to
 * carry; sign-out lands on sign-in.
 *
 * Pure, so it's tested without a browser; the shell feeds it each URL it renders.
 */

/** The query keys the dock lives in. `ev` is Evidence's own and is never carried: a source belongs to the page it was opened on. */
export const DOCK_KEYS = ["ask", "askv"] as const;

/**
 * Paths that are never a page in the shell. `keep-dock.test.ts` reads the tree: every route handler
 * under `src/app` is matched and no shell page is, so a new file route can't start carrying Ask by
 * accident and no page loses it.
 */
export const NEVER_CARRY: readonly RegExp[] = [
  /^\/api(\/|$)/,
  /^\/sign-in(\/|$)/,
  /^\/welcome(\/|$)/,
  /^\/r\//,
  // Route handlers that answer with a file or data, not a page.
  /^\/content\/[^/]+\/(file|word)$/,
  /^\/content\/[^/]+\/image\/[^/]+$/,
  /^\/content\/(word|hits|export)$/,
  /^\/content\/export\/markdown$/,
  /^\/content\/facts\/export$/,
  /^\/intake\/[^/]+\/file\//,
  /^\/rfps\/[^/]+\/decision\/exceptions$/,
  /^\/rfps\/[^/]+\/decision\/summary\/file$/,
  /^\/rfps\/[^/]+\/drafting\/proposal\/file$/,
  /^\/rfps\/[^/]+\/exhibits\/file\/[^/]+$/,
  /^\/rfps\/[^/]+\/expert-files\/[^/]+$/,
  /^\/rfps\/[^/]+\/export\/changes\/[^/]+\/picture\/[^/]+$/,
  /^\/rfps\/[^/]+\/export\/(word|crm|package|portal)$/,
  /^\/rfps\/[^/]+\/requirements\/(file|passages)\/[^/]+$/,
  /^\/rfps\/[^/]+\/requirements\/gates-export$/,
  /^\/rfps\/[^/]+\/export\/questionnaire\//,
  /^\/rfps\/[^/]+\/submission\/matrix$/,
  /^\/settings\/system\/labels\/(csv|reads)$/,
  /^\/settings\/system\/activity\/export$/,
  /^\/people\/export$/,
  /^\/insights\/export$/,
  /^\/\.well-known\/security\.txt$/,
];

export const neverCarries = (pathname: string): boolean => NEVER_CARRY.some((r) => r.test(pathname));

/** Where the person is, without the dock's keys: a change here is a move to another page or view. */
export function placeOf(pathname: string, search: URLSearchParams): string {
  const rest = new URLSearchParams(search);
  for (const k of DOCK_KEYS) rest.delete(k);
  const q = rest.toString();
  return q ? `${pathname}?${q}` : pathname;
}

export interface DockSeen {
  place: string;
  /** The conversation the dock shows: the URL's, or the one held while a move's replace lands. */
  ask: string | null;
  askv: string | null;
  /** The last Back or Forward already accounted for (`DockNow.traversal.n`). */
  traversal: number;
  /** A move left `ask` behind, and the shell is putting it back. */
  carrying: boolean;
}

/** The latest Back or Forward: how many so far, and the place it went to. */
export interface Traversal {
  n: number;
  place: string;
}

export interface DockNow {
  pathname: string;
  search: URLSearchParams;
  /** Noted as the press happens, before the router renders where it went. */
  traversal: Traversal;
}

export function firstDock(now: DockNow): DockSeen {
  return { place: placeOf(now.pathname, now.search), ask: now.search.get("ask"), askv: now.search.get("askv"), traversal: now.traversal.n, carrying: false };
}

/**
 * The dock after the URL becomes `now`; the same object when nothing changed, so the shell can
 * compare by identity.
 * - The URL names a conversation: that one, as it says.
 * - The same place without `ask`: closed (Esc, ⌘J, the close control), unless a carry is still
 *   landing.
 * - Another place without `ask`, reached by Back or Forward: closed, as history says.
 * - Another place without `ask`, reached any other way, while Ask was open, on a page in the
 *   shell: carried, holding the conversation until the replace lands.
 * Every move uses up the latest Back or Forward, so a later link to the same place still carries.
 */
export function nextDock(prev: DockSeen, now: DockNow): DockSeen {
  const place = placeOf(now.pathname, now.search);
  const ask = now.search.get("ask");
  const askv = now.search.get("askv");
  const moved = place !== prev.place;
  const back = moved && now.traversal.n !== prev.traversal && now.traversal.place === place;
  const traversal = moved ? now.traversal.n : prev.traversal;
  let next: DockSeen;
  if (ask) next = { place, ask, askv, traversal, carrying: false };
  else if (!moved) next = prev.carrying ? prev : { place, ask: null, askv: null, traversal, carrying: false };
  else if (prev.ask && !back && !neverCarries(now.pathname)) next = { place, ask: prev.ask, askv: prev.askv, traversal, carrying: true };
  else next = { place, ask: null, askv: null, traversal, carrying: false };
  const same = next.place === prev.place && next.ask === prev.ask && next.askv === prev.askv && next.traversal === prev.traversal && next.carrying === prev.carrying;
  return same ? prev : next;
}
