"use client";

import { useEffect } from "react";

/**
 * Opens the folded `<details>` it sits in when the address points at something inside it (#authorize-form, #s-receipt…),
 * on load, on every hash change, and on a press of an in-page link (a second press of the same link, or a Next Link that
 * pushes the hash, fires no hashchange). Chrome opens a fold for a link into it on its own; Safari does not, so this does
 * it the same way everywhere (D-332, the Checklist's fold past the deadline).
 */
export function OpenOnHash({ id }: { id: string }) {
  useEffect(() => {
    const openFor = (hash: string, scroll: boolean) => {
      const fold = document.getElementById(id);
      // A malformed hash (#%) is not an address into the page; decoding it must not take the page down.
      let name: string;
      try {
        name = decodeURIComponent(hash.replace(/^#/, ""));
      } catch {
        return;
      }
      const target = name ? document.getElementById(name) : null;
      if (!(fold instanceof HTMLDetailsElement) || !target || !fold.contains(target) || target === fold) return;
      if (!fold.open) fold.open = true;
      if (scroll) target.scrollIntoView({ block: "start" });
      else requestAnimationFrame(() => target.scrollIntoView({ block: "start" }));
    };
    const onHash = () => openFor(window.location.hash, true);
    const onClick = (e: MouseEvent) => {
      const link = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (!(link instanceof HTMLAnchorElement)) return;
      const url = new URL(link.href, window.location.href);
      if (url.hash && url.pathname === window.location.pathname) openFor(url.hash, false);
    };
    onHash();
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("click", onClick, true);
    };
  }, [id]);
  return null;
}
