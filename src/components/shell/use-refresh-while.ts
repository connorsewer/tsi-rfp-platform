"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";

/**
 * Reads the page again every `everyMs` while `active`, so a background run's progress shows on its own.
 * `forMs` stops the reads that long after `active` turned on (a run that may never say it ended).
 *
 * The next read starts only `everyMs` after the last one has landed, never on a fixed clock. A page
 * the server takes longer than `everyMs` to build would otherwise be asked for again before it is
 * done: the browser drops the old request, but the server still builds every one, so builds pile up
 * and block every other request (live, 10 Nov 2026: a 4-second clock against a 40-second page).
 *
 * Every page that re-reads itself on a timer goes through here; `refresh-guard.test.ts` holds that.
 */
export function useRefreshWhile(active: boolean, everyMs = 4_000, { forMs }: { forMs?: number } = {}): void {
  const router = useRouter();
  const [reading, startReading] = useTransition();
  const began = useRef<number | null>(null);
  useEffect(() => {
    if (!active) {
      began.current = null;
      return;
    }
    began.current ??= Date.now();
    if (reading || (forMs !== undefined && Date.now() - began.current > forMs)) return;
    const t = setTimeout(() => startReading(() => router.refresh()), everyMs);
    return () => clearTimeout(t);
  }, [active, reading, everyMs, forMs, router]);
}
