"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/** The slot at the right end of a stage's sub-nav row (stage-bar.tsx). */
export const STAGE_ACTIONS_ID = "stage-actions";

/**
 * P5 (beauty pass): a stage view's one page-level act sits at the end of the sub-nav row
 * instead of in a band of its own. On the server it renders nothing; it appears on hydration.
 */
export function StageActions({ children }: { children: React.ReactNode }) {
  // The slot is rendered by the layout above this page, so it exists by the time the page hydrates.
  const slot = useSyncExternalStore(
    noop,
    () => document.getElementById(STAGE_ACTIONS_ID),
    () => null,
  );
  return slot ? createPortal(children, slot) : null;
}

const noop = () => () => {};
