"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** The slot at the right end of a stage's sub-nav row (stage-bar.tsx). */
export const STAGE_ACTIONS_ID = "stage-actions";

/**
 * P5 (beauty pass): a stage view's one page-level act sits at the end of the sub-nav row
 * instead of in a band of its own. Until the slot is found (first paint), it renders nothing.
 */
export function StageActions({ children }: { children: React.ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(STAGE_ACTIONS_ID)), []);
  return slot ? createPortal(children, slot) : null;
}
