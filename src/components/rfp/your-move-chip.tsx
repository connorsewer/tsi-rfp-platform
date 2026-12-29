"use client";

import { ArrowRight } from "lucide-react";
import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { HIT_Y } from "@/components/ui/hit-area";
import { cn } from "@/lib/utils";
import { names, waitingHref } from "./chain-line";

/**
 * D-289 (DESIGN.md rule 3): the act this RFP waits on you for, as one blue chip in the facts row, under the name (D-332). It is a link
 * to the page that owns the act, never an ink button, so each view keeps its one primary. On that page it stays
 * as quiet grey words with no fill and no link (a fill would read as a tag or a disabled button, rule 7), since
 * the page's own button takes the act (`alsoOn` names a second page whose button does, D-657): the frame stands still between a stage's views, and where the chips wrap
 * no empty line opens. It keeps its width (30ch at most), except on a phone (below).
 *
 * D-354: on a phone the facts row stays one line. The blue chip shows the act alone (its arrow says it is a link, and
 * "Your next step:" stays for screen readers), its words give way with "…" rather than wrap, and on the act's own page
 * the grey words are read only by a screen reader, since that page's button is the next thing under the header.
 */
export function YourMoveChip({ move }: { move: { title: string; href: string; alsoOn?: string | null } }) {
  const pathname = usePathname();
  // Overview and Start lead with the same act (D-636), and are no stage's view, so there the chip keeps no room.
  if (/^\/rfps\/[^/]+\/(overview|start)$/.test(pathname)) return null;
  const words = (
    <>
      <span className="shrink-0 @max-xl:sr-only">Your next step:</span>
      <span className="min-w-0 truncate font-normal" title={move.title}>
        {move.title}
      </span>
    </>
  );
  const chip = "inline-flex h-6 max-w-[30ch] min-w-0 shrink-0 items-center gap-1 rounded-xs px-1.5 text-control font-medium @max-xl:shrink";
  if (names(move.href, pathname) || move.alsoOn === pathname)
    return (
      <span data-move="here" className={cn(chip, "text-muted-foreground @max-xl:sr-only")}>
        {words}
      </span>
    );
  return (
    <Link href={waitingHref(move.href, pathname)} data-move className={cn(chip, HIT_Y, "bg-blue-soft text-blue-text outline-none hover:underline focus-visible:focus-ring")}>
      {words}
      <ArrowRight aria-hidden className="size-3.5 shrink-0" />
    </Link>
  );
}
