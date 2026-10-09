"use client";

import { useEffect, useState } from "react";

/**
 * R5b: the ghost next move for the RFP the page is on, read when the panel opens, when the page
 * changes and when a turn ends; never while one runs, and none on a page with no RFP. The one place
 * the ghost comes from: when WO-ask step 4's next-moves rules land, they answer at the same endpoint.
 */
export function useGhost(rfp_id: string | null, running: boolean): string | null {
  const [read, setRead] = useState<{ rfp_id: string; next: string | null } | null>(null);
  useEffect(() => {
    if (!rfp_id || running) return;
    let current = true;
    fetch(`/api/ask/next?rfp=${encodeURIComponent(rfp_id)}`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ next?: unknown }>) : null))
      .then((body) => {
        if (current) setRead({ rfp_id, next: typeof body?.next === "string" ? body.next : null });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [rfp_id, running]);
  return rfp_id && !running && read?.rfp_id === rfp_id ? read.next : null;
}
