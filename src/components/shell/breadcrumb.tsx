"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { locate } from "@/components/rfp/stages";
import { CONTENT_SEGMENT_LABELS, SEGMENT_LABELS } from "./nav";
import { cn } from "@/lib/utils";
import { useShellState } from "./shell-state";

/**
 * Ids are replaced by the RFP's short name or the library item's title; unknown ids are skipped.
 * A name shows only once the shell state is for this very id, so a crumb never names the previous RFP (audit T-08).
 */
type Crumb = { label: string; href: string; last: boolean };

/** Library segments with no page of their own: /content/changes and /content/[id]/compare 404. */
const NO_PAGE = new Set(["changes", "compare"]);

/**
 * Audit RF-10: inside an RFP the crumb names the stage as the stage bar does, then the view when
 * the stage has more than one ("Draft › Library used", "Triage › Requirements").
 */
function rfpPlace(rfpHref: string, rest: string[], search: string): Crumb[] {
  const { stage, sub } = locate(rest, search);
  if (!stage && !sub) return [{ label: "Activity", href: `${rfpHref}/${rest.join("/")}`, last: true }];
  const here = `${rfpHref}/${rest.join("/")}${search ? `?${search}` : ""}`;
  const showSub = sub && (!stage || stage.sub.length > 1);
  const head = stage ? { label: stage.label, href: `${rfpHref}/${stage.sub[0].path}` } : { label: "The RFP", href: `${rfpHref}/${sub!.path}` };
  return showSub ? [{ ...head, last: false }, { label: sub!.label, href: here, last: true }] : [{ ...head, href: here, last: true }];
}

/**
 * Audit U3-38: every Settings view is titled "Settings" and its tabs say which one you're on, so the
 * tabs are the crumb. Policy lives at /policy but is one of those views. The system labels page sits
 * a level down, so it keeps Settings › System as its way back.
 */
function settingsPlace(segments: string[]): Crumb[] | null {
  const tab = segments[0] === "policy" || (segments[0] === "settings" && segments.length === 2 && ["crm", "agents", "system"].includes(segments[1]));
  return tab ? [] : null;
}

export function Breadcrumb() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const shell = useShellState();
  const segments = pathname.split("/").filter(Boolean);
  const inRfp = segments[0] === "rfps" && segments.length > 2;
  const settings = settingsPlace(segments);
  const crumbs: Crumb[] = settings ?? segments.slice(0, inRfp ? 2 : segments.length).flatMap((segment, i) => {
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
    // "Compare" and "Changes from Word" have no page of their own: they name the page you're on, so they aren't links.
    const noPage = inContent && NO_PAGE.has(segment) && i === segments.length - 2;
    if (noPage) return [{ label, href: pathname, last: true }];
    return [{ label, href: `/${segments.slice(0, i + 1).join("/")}`, last: i === segments.length - 1 }];
  });
  if (inRfp && !settings) crumbs.push(...rfpPlace(`/rfps/${segments[1]}`, segments.slice(2), search));
  // Audit SH-29: a one-level page's crumb only repeats its title. A lone crumb above the page
  // (an intake item) stays as the way back.
  if (crumbs.length === 0 || (crumbs.length === 1 && crumbs[0].last)) return null;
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
          <li key={`${i}:${crumb.href}`} className={cn("flex min-w-0 items-center gap-1.5", !crumb.last && !(up && i === crumbs.length - 1) && "max-sm:hidden")}>
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary max-sm:hidden" />}
            {crumb.last ? (
              <span aria-current="page" className="truncate font-semibold text-foreground">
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
