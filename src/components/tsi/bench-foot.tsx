"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/**
 * Deciding one item: the act's footer pinned under the detail's scroller, so "Records as" and the
 * button never scroll away (unified plan PR 8). A page puts one `BenchFootSlot` after its
 * `WorkbenchPane`; a form deep in the pane renders its footer through `InBenchFoot`, and its button
 * names the form with `form=`. With no slot on the page the footer stays where it is written.
 */
export function BenchFootSlot() {
  return <div data-bench-foot className="sticky bottom-0 z-10 shrink-0 border-t border-border bg-surface px-4 py-2.5 empty:hidden @3xl/bench:px-6 @max-xl:[&_kbd]:hidden" />;
}

const still = () => () => {};

export function InBenchFoot({ children }: { children: React.ReactNode }) {
  // The slot is found once the page is in the browser: undefined on the server and while hydrating, so the
  // footer doesn't draw in the pane and then jump; null when the page has no slot.
  const slot = useSyncExternalStore(still, () => document.querySelector("[data-bench-foot]"), () => undefined);
  if (slot) return createPortal(<div className="max-w-measure">{children}</div>, slot);
  return slot === null ? children : null;
}
