"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import { names, waitingHref } from "./chain-line";

/**
 * D-289 (DESIGN.md rule 3): the act this RFP waits on you for, as one blue chip in the name row. It is a link
 * to the page that owns the act, never an ink button, so each view keeps its one primary. On that page it is
 * hidden and keeps its room, so the frame stands still between a stage's views. It keeps its width (30ch at most)
 * and the RFP's name gives way, since the name is in the top bar's crumb too.
 */
export function YourMoveChip({ move }: { move: { title: string; href: string } }) {
  const pathname = usePathname();
  // Overview draws the same act as its Your move card, and is no stage's view, so there the chip keeps no room.
  if (/^\/rfps\/[^/]+\/overview$/.test(pathname)) return null;
  const here = names(move.href, pathname);
  return (
    <Link
      href={waitingHref(move.href, pathname)}
      data-move
      aria-hidden={here || undefined}
      tabIndex={here ? -1 : undefined}
      className={cn(
        "inline-flex h-6 max-w-[30ch] min-w-0 shrink-0 items-center gap-1 rounded-xs bg-blue-soft px-1.5 text-control font-medium text-blue-text outline-none hover:underline focus-visible:focus-ring",
        here && "invisible",
      )}
    >
      <span className="shrink-0">Your move:</span>
      <span className="min-w-0 truncate font-normal" title={move.title}>
        {move.title}
      </span>
      <ArrowRight aria-hidden className="size-3.5 shrink-0" />
    </Link>
  );
}
