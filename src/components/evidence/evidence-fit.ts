import type { Evidence } from "@/lib/evidence/load";
import { fitsShape } from "@/lib/evidence/shape";

/**
 * What the panel may show from its memory for a reference: only evidence in the shape this code reads.
 * The check sits with the panel, not only in the memory: when a tab open across a deploy loads the new
 * panel, the bundler can hand it the memory module the old build already loaded, with the old reads in it
 * and none of the memory's own checks. The panel is the code that reads the new fields, so it checks.
 */
export function shownFromMemory(fresh: Evidence | undefined, kept: Evidence | undefined): Evidence | undefined {
  if (fresh && fitsShape(fresh)) return fresh;
  if (kept && fitsShape(kept)) return kept;
  return undefined;
}

/** Whether the panel must read the reference again: nothing read since the last write, or a read in another shape. */
export const needsRead = (fresh: Evidence | undefined): boolean => !(fresh && fitsShape(fresh));
