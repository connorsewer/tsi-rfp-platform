import type { Placement } from "./compliance-suggest";

/**
 * D-121: what Use puts in an open instruction's Confirm field from the place suggested for it, the place and the words that
 * meet it. The compliance matrix and the instruction's always-human card (WO-ask step 3) offer the same words. Client-safe.
 */
export const howFrom = (p: Pick<Placement, "where" | "passage">): string => (p.passage ? `${p.where}: "${p.passage}"` : p.where);
