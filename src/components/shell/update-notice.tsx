"use client";

import { RefreshCw } from "lucide-react";
import { log } from "@/lib/log/logger";
import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { RESEND_WAITS_MS, canResend, gapAnswer, isMissingAction, isServerAction, joinable, readBuild, sameAct, timed } from "@/lib/log/stale-build";

/**
 * D-335. A page left open across a deploy runs the build before. It learns of the new one two
 * ways: it asks `/api/build` now and then, or one of its server actions comes back "not found".
 * Next would throw on that answer and the error boundary would take the page, typed text and all;
 * instead the act is held (its promise never settles, so nothing claims a save) and the page stays
 * as it was under one line that says to reload.
 *
 * D-387. An act sent while a deploy or a restart swaps the copies gets the proxy's 502 and is sent again
 * after 2, 4, 8, 16 and 30 seconds, under a quiet line that says so (many acts have no pending button). On the
 * same build it then saves as usual and the line goes; on a new build that lacks it it is held as above;
 * if no copy answers in that minute, or an answer is slow or a 504 (the act may have run), it is held as
 * not reached. The same act pressed again meanwhile joins the one being sent, so it is never sent twice.
 * Leaving the page while an act is held or being sent again loses it: accepted, with no leave question.
 *
 * `found`: the check saw a new build. `held`: an act did not reach the server's code, so it did not happen.
 * `unreached`: an act found no running copy in a minute, so it did not happen. `resending`: an act is
 * being sent again; this one alone goes away.
 */
type Notice = "found" | "held" | "unreached" | "resending" | null;
type Held = "held" | "unreached";
const isHeld = (n: Notice): n is Held => n === "held" || n === "unreached";

const CHECK_MS = 60_000;
/** A tab back in front after this long asks at once; a quick switch away and back waits for the next check. */
const AWAY_MS = 30_000;

let notice: Exclude<Notice, "resending"> = null;
/** Acts being sent again now. */
let resending = 0;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((fn) => fn());

function show(next: Exclude<Notice, "resending" | null>) {
  // One line: a held act outranks a found build, the first held act's line stays, and a second of either changes nothing.
  if (isHeld(notice) || notice === next) return;
  notice = next;
  // A held act's button keeps its pending look for good; globals.css takes its spinner away.
  if (isHeld(next)) document.documentElement.dataset.updateHeld = "";
  tell();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** D-430: an act is being sent again, or is held, so a page in the middle of an edit does not read itself again yet. */
export const sendingNow = (): boolean => resending > 0 || isHeld(notice);

/** The line shown: a held act's, else the resend's while one runs, else a found build's. */
const current = (): Notice => (isHeld(notice) ? notice : resending > 0 ? "resending" : notice);

let plain: typeof fetch | null = null;
const never = () => new Promise<Response>(() => {});
const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms));
const drop = (response: Response) => void response.body?.cancel().catch(() => {});

/** Acts being sent again: a second press of the same act joins the one running. */
const sending = joinable();

/** One line in the browser's log per resend and per outcome (D-387). */
const note = (line: string) => log.warn("resend", line);

/** Sends again through the gap under the resend line; held once a send is slow or the waits are over. */
async function resend(send: () => Promise<Response>, signal: AbortSignal | null | undefined): Promise<Response> {
  resending++;
  tell();
  let answer: ReturnType<typeof gapAnswer> = "resend";
  let response: Response | null = null;
  try {
    for (const [n, ms] of RESEND_WAITS_MS.entries()) {
      if (signal?.aborted) break;
      await wait(ms);
      note(`the server is restarting; sending your change again (${n + 1} of ${RESEND_WAITS_MS.length}).`);
      const sent = await timed(send);
      response = sent.response;
      answer = gapAnswer(response, sent.ms);
      if (answer !== "resend") break;
      drop(response);
    }
  } finally {
    resending--;
    tell();
  }
  if (!response || answer !== "answer") {
    if (response) drop(response);
    note("the server could not be reached; your change was not saved.");
    show("unreached");
    return never();
  }
  note("your change was sent again and reached the server.");
  return settle(response);
}

/** A missing action's answer is held (D-335); every other answer passes as it came. */
function settle(response: Response): Promise<Response> | Response {
  if (!isMissingAction(response)) return response;
  drop(response);
  show("held");
  return never();
}

/**
 * Wraps fetch once per page and returns the fetch from before. Only a server action's answers change: the
 * restart gap's is sent again (D-387), and a missing action's is held (D-335). Every other response passes as it came.
 */
function holdMissingActions(): typeof fetch {
  if (plain) return plain;
  const original = window.fetch;
  plain = original;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const [input, init] = args;
    if (!isServerAction(input, init)) return original.apply(this, args);
    const send = () => original.apply(this, args);
    // A request that can't be sent again exactly as it was meets the gap as it did before D-387.
    if (!init || !canResend(input, init)) return settle(await send());
    // The same act pressed again while it is being sent again joins it, and is not sent a second time.
    const key = sameAct(init);
    const joined = sending.join(key);
    if (joined) return joined;
    const { response, ms } = await timed(send);
    const answer = gapAnswer(response, ms);
    if (answer === "answer") return settle(response);
    drop(response);
    if (answer === "unreached") {
      note("the server could not be reached; your change was not saved.");
      show("unreached");
      return never();
    }
    // A press sent before this one met the gap met it too: it joins the resend already running.
    return sending.join(key) ?? sending.start(key, resend(send, init.signal));
  } as typeof fetch;
  return original;
}

/**
 * A held act stays first in Next's queue and React ties later transitions to it, so after one no
 * client navigation lands. A link press loads its page in full instead; an unsaved edit still gets
 * the browser's leave question first.
 */
function onHeldLinkPress(e: MouseEvent) {
  if (!isHeld(notice) || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const to = new URL(a.href, window.location.href);
  if (to.origin !== window.location.origin) return;
  // A link within the page ("Skip to the answer") moves nothing and loses nothing.
  if (to.pathname === window.location.pathname && to.search === window.location.search && to.hash) return;
  e.preventDefault();
  e.stopPropagation();
  window.location.assign(to.href);
}

export function UpdateNotice({ build }: { build: string }) {
  const state = useSyncExternalStore(subscribe, current, () => null);

  useEffect(() => {
    const plainFetch = holdMissingActions();
    window.addEventListener("click", onHeldLinkPress, true);
    const unlisten = () => window.removeEventListener("click", onHeldLinkPress, true);
    // `next dev` has no build id to compare.
    if (build === "dev") return unlisten;
    let stopped = false;
    let hiddenAt = 0;
    const check = async () => {
      if (stopped || notice || document.visibilityState !== "visible") return;
      try {
        const r = await plainFetch("/api/build", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
        if (!r.ok) return;
        const now = readBuild(await r.json());
        // Only a build id that is there and different counts; a failed or odd answer (the restart gap) waits for the next check.
        if (now && now !== build) show("found");
      } catch {
        // Offline, restarting or signed out: try again on the next check.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt >= AWAY_MS) void check();
      hiddenAt = 0;
    };
    // The next check waits for the last one to land (D-467).
    let timer: number | undefined;
    const next = () => {
      timer = window.setTimeout(async () => {
        await check();
        if (!stopped && !notice) next();
      }, CHECK_MS);
    };
    next();
    const stop = subscribe(() => {
      if (notice) window.clearTimeout(timer);
    });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      unlisten();
      window.clearTimeout(timer);
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [build]);

  const host = useOpenModal(state !== null);
  return (
    <>
      <div role="status" aria-live="polite" className="sticky top-0 z-30 shrink-0">
        {state && <Line state={state} className="justify-center border-b border-border px-3 py-1.5" />}
      </div>
      {state && host && createPortal(<ModalLine state={state} />, host)}
    </>
  );
}

const WORDS: Record<Exclude<Notice, null>, string> = {
  held: "Signet was updated. Your last change was not saved. Copy any text you typed, then reload the page.",
  resending: "Signet is restarting. Your change is being sent again. Please wait.",
  unreached: "Signet could not be reached. Your last change was not saved. Copy any text you typed, then reload the page.",
  found: "Signet was updated. Reload the page to continue.",
};

function Line({ state, className }: { state: Exclude<Notice, null>; className: string }) {
  return (
    <div data-update-notice={state} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 bg-surface-selected text-meta text-foreground ${className}`}>
      <span className="flex min-w-0 items-start gap-2 text-pretty">
        <RefreshCw aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>{WORDS[state]}</span>
      </span>
      {/* size sm is 44 px tall on a touch screen (pointer-coarse:min-h-11 in button.tsx). */}
      {/* While an act is being sent again a reload would lose it, so that line has no press. */}
      {state !== "resending" && (
        <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
          Reload page
        </Button>
      )}
    </div>
  );
}

/** The same line inside an open dialog or sheet, whose modal makes the page behind it, and the line above, inert. */
function ModalLine({ state }: { state: Exclude<Notice, null> }) {
  // A live region announces what arrives after it is there, so the words follow it in a moment.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setReady(true), 50);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div role="status" aria-live="polite">
      {ready && <Line state={state} className="rounded-sm border border-border px-3 py-2" />}
    </div>
  );
}

const MODALS = '[data-slot="dialog-content"], [data-slot="sheet-content"], [data-slot="alert-dialog-content"]';

/** A box at the top of the dialog or sheet open now, the last one opened, moved as they open and close. */
function useOpenModal(active: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!active) return;
    let box: HTMLElement | null = null;
    const place = () => {
      const open = [...document.querySelectorAll<HTMLElement>(MODALS)].filter((m) => !m.hasAttribute("data-closed") && !m.hasAttribute("data-ending-style"));
      const top = open.at(-1) ?? null;
      if (box?.parentElement === top) return;
      box?.remove();
      box = null;
      if (top) {
        box = document.createElement("div");
        box.dataset.updateNoticeHost = "";
        // Clear of the close button in the top corner.
        box.className = "pr-8";
        top.prepend(box);
      }
      setHost(box);
    };
    place();
    const watch = new MutationObserver(place);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-closed", "data-ending-style"] });
    return () => {
      watch.disconnect();
      box?.remove();
      setHost(null);
    };
  }, [active]);
  return host;
}
