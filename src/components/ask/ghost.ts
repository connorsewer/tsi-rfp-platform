"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/** The ghost, and on an RFP page the page's own next act for the empty state (D3). */
export type Ghost = { next: string | null; act: string | null };
const NONE: Ghost = { next: null, act: null };

/**
 * The ghost next move for the RFP the page is on, or on Today across the person's RFPs: read when
 * the panel opens, when the page changes and when a turn ends; never while one runs, and none on
 * any other page. The one place the ghost comes from: the next-moves rules answer at the same endpoint,
 * with the page's next act beside it.
 */
export function useGhost(rfp_id: string | null, running: boolean): Ghost {
  const path = usePathname();
  const today = path === "/today";
  const where = rfp_id ? `rfp=${encodeURIComponent(rfp_id)}&on=${encodeURIComponent(path)}` : today ? "page=today" : null;
  const [read, setRead] = useState<({ where: string } & Ghost) | null>(null);
  useEffect(() => {
    if (!where || running) return;
    let current = true;
    fetch(`/api/ask/next?${where}`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<{ next?: unknown; act?: unknown }>) : null))
      .then((body) => {
        if (current) setRead({ where, next: typeof body?.next === "string" ? body.next : null, act: typeof body?.act === "string" ? body.act : null });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [where, running]);
  return where && !running && read?.where === where ? read : NONE;
}
