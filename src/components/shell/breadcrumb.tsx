"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CONTENT_SEGMENT_LABELS, SEGMENT_LABELS } from "./nav";
import { cn } from "@/lib/utils";
import { useShellState } from "./shell-state";

/**
 * Ids are replaced by the RFP's short name or the library item's title; unknown ids are skipped.
 * A name shows only once the shell state is for this very id, so a crumb never names the previous RFP (audit T-08).
 */
export function Breadcrumb() {
  const pathname = usePathname();
  const shell = useShellState();
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.flatMap((segment, i) => {
    const inContent = segments[0] === "content";
    const isRfpId = segments[0] === "rfps" && i === 1;
    const isItemId = inContent && i === 1 && !CONTENT_SEGMENT_LABELS[segment] && !SEGMENT_LABELS[segment];
    const label = isRfpId
      ? shell.rfpId === segment
        ? shell.rfpName
        : null
      : isItemId
        ? shell.itemId === segment
          ? shell.itemTitle
          : null
        : ((inContent && i > 0 ? CONTENT_SEGMENT_LABELS[segment] : undefined) ?? SEGMENT_LABELS[segment]);
    if (!label) return [];
    return [{ label, href: `/${segments.slice(0, i + 1).join("/")}`, last: i === segments.length - 1 }];
  });
  if (crumbs.length === 0) return null;
  // Phones show only where you are, with a back link to the level above: a chain of truncated crumbs reads as nothing.
  // When the page's own segment has no crumb (an intake item), the last crumb is the level above
  // and stays on phones as the back link.
  const up = !crumbs[crumbs.length - 1].last;
  const parent = !up && crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1">
      {parent && (
        <Link href={parent.href} aria-label={`Back to ${parent.label}`} className="-ml-1 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring sm:hidden">
          <ChevronLeft aria-hidden className="size-4" />
        </Link>
      )}
      <ol className="flex min-w-0 items-center gap-1.5 text-table">
        {crumbs.map((crumb, i) => (
          <li key={crumb.href} className={cn("flex min-w-0 items-center gap-1.5", !crumb.last && !(up && i === crumbs.length - 1) && "max-sm:hidden")}>
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary max-sm:hidden" />}
            {crumb.last ? (
              <span aria-current="page" className="truncate font-medium text-foreground">
                {crumb.label}
              </span>
            ) : (
              <Link href={crumb.href} className="flex max-w-[16rem] min-w-0 items-center gap-1 rounded-xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring">
                {up && i === crumbs.length - 1 && <ChevronLeft aria-hidden className="-ml-1 size-4 shrink-0 sm:hidden" />}
                <span className="truncate">{crumb.label}</span>
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
