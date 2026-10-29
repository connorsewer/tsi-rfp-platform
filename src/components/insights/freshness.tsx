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
  const [now, setNow] = useState<{ readAt: string; at: number } | null>(null);

  useEffect(() => {
    // Time on screen is measured on this browser's clock from when this read arrived, so a browser
    // clock that is off from the server's never makes the numbers look older or newer than they are.
    const readMs = new Date(readAt).getTime();
    const arrived = Date.now();
    const sinceRead = () => readMs + (Date.now() - arrived);
    // One read per arrival: the timer and coming back to the tab both ask here, and once asked,
    // nothing asks again until the new read arrives (and this effect starts over with it).
    // If a read never arrives, ask again after two minutes rather than stop for good.
    let asked = 0;
    const readIfOld = () => {
      if ((asked && Date.now() - asked < 2 * REFRESH_MS) || document.visibilityState !== "visible" || sinceRead() - readMs < REFRESH_MS) return;
      asked = Date.now();
      router.refresh();
    };
    const tick = window.setInterval(() => {
      setNow({ readAt, at: sinceRead() });
      readIfOld();
    }, 15_000);
    document.addEventListener("visibilitychange", readIfOld);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", readIfOld);
    };
  }, [router, readAt]);

  // Until the first tick after each read the server's words stand: it read the numbers just now.
  const at = now?.readAt === readAt ? now.at : new Date(readAt).getTime();
  return (
    <>
      Updated {agoWords(readAt, at)}
      {crmAt && <> · CRM synced {agoWords(crmAt, at)}</>}
    </>
  );
}
