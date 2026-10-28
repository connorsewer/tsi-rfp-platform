"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { agoWords } from "@/lib/insights/ago";

/** How often an open Insights page reads its numbers again while it is on screen. */
const REFRESH_MS = 60_000;

/**
 * The facts line under an Insights title (D-326): when the numbers were read and, once the CRM syncs,
 * when it last did. While the tab is on screen the page reads its numbers again every minute, and at
 * once when the person comes back to a tab left more than a minute. The server renders `readAt` fresh
 * each time, so the words reset with each read.
 */
export function InsightsFreshness({ readAt, crmAt }: { readAt: string; crmAt: string | null }) {
  const router = useRouter();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    const read = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    const back = () => {
      if (document.visibilityState === "visible" && Date.now() - new Date(readAt).getTime() > REFRESH_MS) router.refresh();
    };
    document.addEventListener("visibilitychange", back);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(read);
      document.removeEventListener("visibilitychange", back);
    };
  }, [router, readAt]);

  // Until the first tick the server's words stand: it read the numbers just now.
  const at = now ?? new Date(readAt).getTime();
  return (
    <>
      Updated {agoWords(readAt, at)}
      {crmAt && <> · CRM synced {agoWords(crmAt, at)}</>}
    </>
  );
}
