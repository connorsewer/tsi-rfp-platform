"use client";

import { useEffect } from "react";

/**
 * Audit IX-25. While an edit is unsaved, leaving asks first: a link click, J/K (through
 * `confirmLeave`), a reload or closing the tab. `leaves` says which URLs count as leaving;
 * by default any other path does, so a link that only opens a side panel doesn't ask.
 */
const guards = new Set<string>();

/** For code that navigates on its own (J/K): true when nothing is unsaved or the person said discard. */
export function confirmLeave(): boolean {
  const message = [...guards][0];
  return !message || window.confirm(message);
}

const otherPath = (to: URL) => to.pathname !== window.location.pathname;

export function useUnsavedGuard(active: boolean, message: string, leaves: (to: URL) => boolean = otherPath) {
  useEffect(() => {
    if (!active) return;
    guards.add(message);
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    // Capture on the document runs before Next's Link handler; stopping here keeps the page.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const to = new URL(a.href, window.location.href);
      if (to.origin !== window.location.origin || !leaves(to)) return;
      if (window.confirm(message)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", onUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      guards.delete(message);
      window.removeEventListener("beforeunload", onUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [active, message, leaves]);
}

/** Audit IX-09. A shortcut on the page stays out of an open sheet, dialog or palette. */
export function overlayOpen(own?: Element | null): boolean {
  return [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].some((d) => !own || !d.contains(own));
}
