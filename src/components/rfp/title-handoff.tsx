"use client";

import { useEffect } from "react";

/**
 * D-285. On a phone the RFP's name scrolls away with its header; once it has, the top bar's crumb names
 * the RFP instead of the view (breadcrumb.tsx), as Linear's and Jira's phone apps do. The name is watched
 * where it is drawn, `[data-rfp-title]`, and the root carries `data-rfp-title-out` while it is out of view.
 */
export function TitleHandoff() {
  useEffect(() => {
    const title = document.querySelector("[data-rfp-title]");
    if (!title) return;
    const root = document.documentElement;
    const io = new IntersectionObserver(([e]) => root.toggleAttribute("data-rfp-title-out", !e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 60));
    io.observe(title);
    return () => {
      io.disconnect();
      root.removeAttribute("data-rfp-title-out");
    };
  }, []);
  return null;
}
