"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { SEGMENT_LABELS } from "./nav";

/** Ids are skipped; the RFP workspace header carries the RFP name. */
export function Breadcrumb({ rfpName }: { rfpName: string | null }) {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.flatMap((segment, i) => {
    const isRfpId = segments[0] === "rfps" && i === 1;
    const label = isRfpId ? rfpName : SEGMENT_LABELS[segment];
    if (!label) return [];
    return [{ label, href: `/${segments.slice(0, i + 1).join("/")}`, last: i === segments.length - 1 }];
  });
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex items-center gap-1.5 truncate text-sm">
        {crumbs.map((crumb, i) => (
          <li key={crumb.href} className="flex items-center gap-1.5">
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />}
            {crumb.last ? (
              <span aria-current="page" className="truncate font-semibold">{crumb.label}</span>
            ) : (
              <Link href={crumb.href} className="max-w-[16rem] truncate text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                {crumb.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
