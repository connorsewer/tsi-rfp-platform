"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * D-516. The Lite bar says which RFP it is drawn for, so the breadcrumb names the Lite tab rather than
 * Full's stage ("Plan › Fields", where Full says "Triage › Fields"). Kept for
 * that RFP only, and cleared when the bar goes, so Full's crumb comes back the moment Full is chosen.
 */
let liteRfp: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether the Lite bar is drawn for this RFP. */
export function useLiteFor(rfpId: string | null): boolean {
  const on = useSyncExternalStore(subscribe, () => liteRfp, () => null);
  return !!rfpId && on === rfpId;
}

/** Rendered by the Lite bar while it is on screen. */
export function useAnnounceLite(rfpId: string) {
  useEffect(() => {
    liteRfp = rfpId;
    emit();
    return () => {
      if (liteRfp === rfpId) liteRfp = null;
      emit();
    };
  }, [rfpId]);
}
