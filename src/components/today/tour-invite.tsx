"use client";

import { Compass, X } from "lucide-react";
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { TOUR_SEEN_KEY } from "@/components/shell/tour-card";

const noSubscribe = () => () => {};

function readSeen(): boolean {
  try {
    return localStorage.getItem(TOUR_SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Flow review Phase 3 (FX-05): one quiet line under the queue until the person finishes the
 * tour or hides the line. ⌘K "Take the tour" starts it again any time.
 */
export function TourInvite({ href }: { href: string }) {
  // The server and the first paint assume seen, so the line never flashes for people who have.
  const seen = useSyncExternalStore(noSubscribe, readSeen, () => true);
  const [dismissed, setDismissed] = useState(false);
  if (seen || dismissed) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(TOUR_SEEN_KEY, "1");
    } catch {
      // Storage refused: it comes back next visit, which is harmless.
    }
  };
  return (
    <div className="flex items-center gap-2 border-b border-border px-4 py-2 text-table">
      <Compass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-muted-foreground">
        New here?{" "}
        <Link href={href} className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
          Take the two-minute tour
        </Link>
      </span>
      <button type="button" onClick={dismiss} aria-label="Hide the tour invitation" className="-mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
