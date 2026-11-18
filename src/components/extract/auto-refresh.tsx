"use client";

import { useRefreshWhile } from "@/components/shell/use-refresh-while";

/** Re-reads the page every few seconds while a job runs, so its progress line moves on its own. */
export function AutoRefresh({ active, everyMs = 4_000 }: { active: boolean; everyMs?: number }) {
  useRefreshWhile(active, everyMs);
  return null;
}
