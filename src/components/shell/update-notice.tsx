"use client";

import { RefreshCw } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { isMissingAction, readBuild } from "@/lib/log/stale-build";

/**
 * D-335. A page left open across a deploy runs the build before. It learns of the new one two
 * ways: it asks `/api/build` now and then, or one of its server actions comes back "not found".
 * Next would throw on that answer and the error boundary would take the page, typed text and all;
 * instead the act is held (its promise never settles, so nothing claims a save) and the page stays
 * as it was under one line that says to reload.
 *
 * `found`: the check saw a new build. `held`: an act did not reach the server's code, so it did not happen.
 */
type Notice = "found" | "held" | null;

const CHECK_MS = 60_000;
/** A tab back in front after this long asks at once; a quick switch away and back waits for the next check. */
const AWAY_MS = 30_000;

let notice: Notice = null;
const listeners = new Set<() => void>();

function show(next: Exclude<Notice, null>) {
  // One line: a held act outranks a found build, and a second of either changes nothing.
  if (notice === "held" || notice === next) return;
  notice = next;
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const current = () => notice;

let plain: typeof fetch | null = null;
/** Wraps fetch once per page and returns the fetch from before. Only the answer to a missing action changes; every other response passes as it came. */
function holdMissingActions(): typeof fetch {
  if (plain) return plain;
  const original = window.fetch;
  plain = original;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const response = await original.apply(this, args);
    if (!isMissingAction(response)) return response;
    void response.body?.cancel().catch(() => {});
    show("held");
    return new Promise<Response>(() => {});
  } as typeof fetch;
  return original;
}

/**
 * A held act stays first in Next's queue and React ties later transitions to it, so after one no
 * client navigation lands. A link press loads its page in full instead; an unsaved edit still gets
 * the browser's leave question first.
 */
function onHeldLinkPress(e: MouseEvent) {
  if (notice !== "held" || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const to = new URL(a.href, window.location.href);
  if (to.origin !== window.location.origin) return;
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
    const timer = window.setInterval(check, CHECK_MS);
    const stop = subscribe(() => {
      if (notice) window.clearInterval(timer);
    });
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      unlisten();
      window.clearInterval(timer);
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [build]);

  return (
    <div role="status" aria-live="polite" className="sticky top-0 z-30 shrink-0">
      {state && (
        <div
          data-update-notice={state}
          className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b border-border bg-surface-selected px-3 py-1.5 text-meta text-foreground"
        >
          <span className="flex min-w-0 items-start gap-2 text-pretty">
            <RefreshCw aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {state === "held"
                ? "Signet was updated. Your last change was not saved. Copy any text you typed, then reload the page."
                : "Signet was updated. Reload the page to continue."}
            </span>
          </span>
          <Button type="button" variant="secondary" size="sm" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        </div>
      )}
    </div>
  );
}
