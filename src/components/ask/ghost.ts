"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/** D3. */
export type Ghost = { next: string | null; act: string | null };
const NONE: Ghost = { next: null, act: null };

/** Read when the panel opens, the page changes or a turn ends; never while one runs. The one place the ghost comes from. */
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
