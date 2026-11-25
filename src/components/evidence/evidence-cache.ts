import type { Evidence } from "@/lib/evidence/load";
import { fitsShape } from "@/lib/evidence/shape";
import { UPDATED_RELOAD } from "@/lib/log/stale-build";

/**
 * The evidence the panel has fetched, by reference, for this tab. A write anywhere can change what a
 * reference shows (an answer's claims and version, an entry's trust or owner, a fact's value), so every
 * write calls `clearEvidenceCache`: the acts' Undo toast, an Ask card press, a settled Ask turn, Undo this
 * turn, and the editors that save without a toast. What was showing stays on screen for its own reference
 * while the panel reads it again, so the panel never empties and never shows another reference's evidence.
 */
/** The panel's one sentence for any read that fails, the first or one after a write. */
export const EVIDENCE_NOT_LOADED = "The evidence did not load.";
/** A read that came back in a shape this page's code does not read: the server runs a newer build (D-335 words). */
export const EVIDENCE_NEEDS_RELOAD = UPDATED_RELOAD;

let fresh = new Map<string, Evidence>();
/** Read before the last write: shown only for the same reference, until its new read arrives. */
let kept = new Map<string, Evidence>();
let generation = 0;
const listeners = new Set<() => void>();

export const subscribeEvidence = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const evidenceGeneration = () => generation;

/** Only evidence in the shape this code reads is ever handed out; anything else (read under another build) is read again. */
const fitting = (data: Evidence | undefined): Evidence | undefined => (data && fitsShape(data) ? data : undefined);

/** Read since the last write; the panel asks again for anything else. */
export const freshEvidence = (ev: string): Evidence | undefined => fitting(fresh.get(ev));
/** What this reference showed before the last write, to keep on screen while it is read again. */
export const keptEvidence = (ev: string): Evidence | undefined => fitting(kept.get(ev));

export function storeEvidence(ev: string, data: Evidence): void {
  if (!fitsShape(data)) return;
  fresh.set(ev, data);
  kept.delete(ev);
}

/** A read again after a write failed: the panel shows the failure, not the old evidence as if current. */
export function dropKept(ev: string): void {
  kept.delete(ev);
}

/** Called after every write, so the panel reads again what it shows. Only what was read since the write before is kept, so nothing kept is more than one write old. */
export function clearEvidenceCache(): void {
  kept = fresh;
  fresh = new Map();
  generation += 1;
  for (const fn of listeners) fn();
}
