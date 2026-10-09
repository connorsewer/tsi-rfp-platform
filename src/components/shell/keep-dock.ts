/**
 * R1, DESIGN.md Ask "Ask follows the person". While Ask is open, a move to another page of the app
 * keeps it open: the destination carries `ask` and `askv`. The URL stays the source of truth, so a
 * pasted link opens the same conversation, and Back and Forward follow history as they always have.
 *
 * Never carried: links that leave the app, downloads, `/api` paths, the route handlers that answer
 * with a file (the Word, CSV and file routes), and the pages that stand outside the shell (sign-in,
 * a welcome link, a review link). Sign-out is a server action, not a link, so it carries nothing.
 *
 * Pure, so it's tested without a browser; the shell wires it to clicks and to `router.push`.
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
  /^\/intake\/[^/]+\/file\//,
  /^\/rfps\/[^/]+\/decision\/exceptions$/,
  /^\/rfps\/[^/]+\/drafting\/proposal\/file$/,
  /^\/rfps\/[^/]+\/export\/(word|crm)$/,
  /^\/rfps\/[^/]+\/export\/questionnaire\//,
  /^\/rfps\/[^/]+\/submission\/matrix$/,
  /^\/settings\/system\/labels\/(csv|reads)$/,
];

export const neverCarries = (pathname: string): boolean => NEVER_CARRY.some((r) => r.test(pathname));

/** The dock's keys as they stand now; empty when Ask is closed. */
export function dockParams(search: URLSearchParams): Array<[string, string]> {
  if (!search.get("ask")) return [];
  return DOCK_KEYS.flatMap((k) => {
    const v = search.get(k);
    return v ? [[k, v] as [string, string]] : [];
  });
}

/**
 * `href` with Ask's keys carried over from `search`, when Ask is open and `href` is a page of this
 * app; otherwise `href` as it was. A destination that names its own `ask` keeps it (a "Go to it"
 * link to another conversation). Relative hrefs resolve against `from`.
 */
export function keepDock(href: string, search: URLSearchParams, from: string): string {
  const carry = dockParams(search);
  if (!carry.length) return href;
  let to: URL;
  try {
    to = new URL(href, from);
  } catch {
    return href;
  }
  const here = new URL(from);
  if (to.origin !== here.origin || neverCarries(to.pathname) || to.searchParams.has("ask")) return href;
  for (const [k, v] of carry) to.searchParams.set(k, v);
  return `${to.pathname}${to.search}${to.hash}`;
}

/** What a click needs to know to be a plain in-app navigation. */
export interface Click {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

/** What an anchor needs to say for its click to carry Ask. */
export interface Anchor {
  href: string;
  target: string;
  download: boolean;
}

/**
 * Where a click on `a` should go with Ask kept open, or null when the click is the browser's own (a
 * modifier, a middle click, a new tab, a download), someone else already handled it, or nothing
 * needs carrying.
 */
export function carriedClick(e: Click, a: Anchor, search: URLSearchParams, from: string): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  if ((a.target && a.target !== "_self") || a.download) return null;
  const to = keepDock(a.href, search, from);
  return to === a.href || new URL(to, from).href === new URL(a.href, from).href ? null : to;
}
