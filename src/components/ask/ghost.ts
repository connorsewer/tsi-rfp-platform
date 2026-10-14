"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/**
 * The ghost next move for the RFP the page is on, or on Today across the person's RFPs: read when
 * the panel opens, when the page changes and when a turn ends; never while one runs, and none on
 * any other page. The one place the ghost comes from: when WO-ask's next-moves rules land, they
 * answer at the same endpoint.
 */
export function useGhost(rfp_id: string | null, running: boolean): string | null {
  const today = usePathname() === "/today";
  const where = rfp_id ? `rfp=${encodeURIComponent(rfp_id)}` : today ? "page=today" : null;
  const [read, setRead] = useState<{ where: string; next: string | null } | null>(null);
  useEffect(() => {
    if (!where || running) return;
    let current = true;
    fetch(`/api/ask/next?${where}`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ next?: unknown }>) : null))
      .then((body) => {
        if (current) setRead({ where, next: typeof body?.next === "string" ? body.next : null });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [where, running]);
  return where && !running && read?.where === where ? read.next : null;
}
