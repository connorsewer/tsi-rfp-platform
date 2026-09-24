"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { CONTENT_SEGMENT_LABELS, SEGMENT_LABELS } from "./nav";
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
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
        {crumbs.map((crumb, i) => (
          <li key={crumb.href} className="flex min-w-0 items-center gap-1.5">
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary" />}
            {crumb.last ? (
              <span aria-current="page" className="truncate font-medium text-foreground">
                {crumb.label}
              </span>
            ) : (
              <Link href={crumb.href} className="max-w-[16rem] truncate text-muted-foreground hover:text-foreground">
                {crumb.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
