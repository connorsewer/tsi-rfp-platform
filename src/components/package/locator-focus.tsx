"use client";

import { useEffect } from "react";

/**
 * Lands a `Citation` link (`#<package_item_id>:<locator>`) on its row: scrolls
 * the row into view, opens that row's extracted text and marks the cited chunk.
 * The text is already on the page, so nothing is fetched.
 */
export function LocatorFocus() {
  useEffect(() => {
    const focus = () => {
      const hash = decodeURIComponent(window.location.hash.slice(1));
      if (!hash) return;
      const colon = hash.indexOf(":");
      const itemId = colon === -1 ? hash : hash.slice(0, colon);
      const locator = colon === -1 ? "" : hash.slice(colon + 1);

      const row = document.getElementById(itemId);
      if (!row) return;
      row.scrollIntoView({ block: "center" });
      row.classList.add("bg-muted");

      const details = document.querySelector<HTMLDetailsElement>(`details[data-item="${CSS.escape(itemId)}"]`);
      if (!details) return;
      details.open = true;

      const chunk = [...details.querySelectorAll<HTMLElement>("li[data-locator]")].find((li) => li.dataset.locator === locator);
      if (!chunk) return;
      chunk.classList.add("bg-muted");
      chunk.setAttribute("aria-current", "true");
      chunk.scrollIntoView({ block: "center" });
    };

    focus();
    // On a full reload the browser restores the old scroll position after load, so land again.
    if (document.readyState !== "complete") {
      window.addEventListener("load", focus, { once: true });
      return () => window.removeEventListener("load", focus);
    }
  }, []);

  return null;
}
