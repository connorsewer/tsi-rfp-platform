"use client";

import { useEffect } from "react";

/**
 * Opens the folded `<details>` it sits in when the address points at something inside it (#authorize-form, #s-receipt…),
 * on load and on every in-page link. Chrome opens a fold for a link into it on its own; Safari does not, so this does it
 * the same way everywhere (D-332, the Checklist's fold past the deadline).
 */
export function OpenOnHash({ id }: { id: string }) {
  useEffect(() => {
    const open = () => {
      const fold = document.getElementById(id);
      const hash = decodeURIComponent(window.location.hash.slice(1));
      const target = hash ? document.getElementById(hash) : null;
      if (!(fold instanceof HTMLDetailsElement) || !target || !fold.contains(target) || target === fold) return;
      if (!fold.open) fold.open = true;
      target.scrollIntoView({ block: "start" });
    };
    open();
    window.addEventListener("hashchange", open);
    return () => window.removeEventListener("hashchange", open);
  }, [id]);
  return null;
}
