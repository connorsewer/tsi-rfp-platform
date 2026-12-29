"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { titleParts } from "@/lib/library/reading";
import Link from "@/components/ui/link";
import { useSearchParams } from "next/navigation";
import { liteTabViews, locate, locateLiteTab, OVERVIEW_PATH, START_PATH } from "@/components/rfp/stages";
import { CONTENT_SEGMENT_LABELS, PLACE_ICONS, SEGMENT_LABELS } from "./nav";
import { IconTile } from "@/components/tsi/icon-tile";
import { PLACE_HUE } from "@/lib/design/identity";
import { placeFor } from "@/lib/shell/nav";
import { cn } from "@/lib/utils";
import { useShellState } from "./shell-state";
import { useCrumbName } from "./crumb-name";
import { useAddress } from "./address";
import { useTeamFeatures } from "@/components/policy/policy-provider";

/**
 * Ids are replaced by the RFP's short name or the library item's title; unknown ids are skipped.
 * A name shows only once the shell state is for this very id, so a crumb never names the previous RFP.
 */
type Crumb = { label: string; href: string; last: boolean };

/** Library segments with no page of their own: /content/changes and /content/[id]/compare 404. */
const NO_PAGE = new Set(["changes", "compare"]);

/**
 * Inside an RFP the crumb names the stage as the stage bar does, then the view when
 * the stage has more than one ("Draft › Library used", "Triage › Requirements").
 */
function rfpPlace(rfpHref: string, rest: string[], search: string, team: boolean): Crumb[] {
  const { stage, sub } = locate(rest, search, team);
  // The views beside the stages: Overview (D-193) and Activity. D-650 (E-57): Start is the Overview's, as the bar lights it.
  if (!stage && !sub && rest[0] === START_PATH) return [{ label: SEGMENT_LABELS[OVERVIEW_PATH] ?? "Overview", href: `${rfpHref}/${OVERVIEW_PATH}`, last: false }, { label: SEGMENT_LABELS[START_PATH] ?? "Start", href: `${rfpHref}/${rest.join("/")}`, last: true }];
  if (!stage && !sub) return [{ label: SEGMENT_LABELS[rest[0]] ?? "Activity", href: `${rfpHref}/${rest.join("/")}`, last: true }];
  const here = `${rfpHref}/${rest.join("/")}${search ? `?${search}` : ""}`;
  // The summary is a page of its own under Decision: Decision stays the way back, the summary names the page.
  if (stage && sub && rest.join("/") === "decision/summary") {
    return [{ label: stage.label, href: `${rfpHref}/${stage.sub[0].path}`, last: false }, { label: sub.label, href: `${rfpHref}/${sub.path}`, last: false }, { label: "Go/no-go summary", href: here, last: true }];
  }
  const showSub = sub && (!stage || stage.sub.length > 1);
  const head = stage ? { label: stage.label, href: `${rfpHref}/${stage.sub[0].path}` } : { label: "The RFP", href: `${rfpHref}/${sub!.path}` };
  return showSub ? [{ ...head, last: false }, { label: sub!.label, href: here, last: true }] : [{ ...head, href: here, last: true }];
}

/** D-516: in Lite the crumb names the Lite tab, as the Lite bar does, then the view when the tab lists more than one. */
function liteRfpPlace(rfpHref: string, rest: string[], search: string, team: boolean): Crumb[] {
  const { tab, sub } = locateLiteTab(rest, search);
  const here = `${rfpHref}/${rest.join("/")}${search ? `?${search}` : ""}`;
  if (!tab) return [];
  const head = { label: tab.label, href: `${rfpHref}/${tab.path}` };
  // The tab's own page is named once ("Start", never "Start > Start"), now that Start holds Plan's views too.
  return sub && sub.path !== tab.path && (liteTabViews(tab.key, team).length > 1 || sub.offRow) ? [{ ...head, last: false }, { label: sub.label, href: here, last: true }] : [{ ...head, href: here, last: true }];
}

/**
 * Every Settings view is titled "Settings" and its tabs say which one you're on, so the
 * tabs are the crumb. Policy lives at /policy but is one of those views.
 */
function settingsPlace(segments: string[]): Crumb[] | null {
  const tab = segments[0] === "policy" || (segments[0] === "settings" && segments.length === 2 && ["crm", "agents", "system"].includes(segments[1]));
  // The place is the crumb on every tab, so a landing names where you are.
  if (tab) return [{ label: "Settings", href: "/settings", last: true }];
  // A page under System is "System › <page>", the one way back, so the page needs no line of its own.
  const under = segments[0] === "settings" && segments[1] === "system" && segments.length === 3 ? SYSTEM_PAGES[segments[2]] : undefined;
  if (!under) return null;
  return [
    { label: "Settings", href: "/settings", last: false },
    { label: "System", href: "/settings/system", last: false },
    { label: under, href: `/${segments.join("/")}`, last: true },
  ];
}

/** The pages under System: the labeling pages sit under Check accuracy, the rest under the Review group. */
const SYSTEM_PAGES: Record<string, string> = { cases: "Label checks", labels: "Label checks", activity: "Activity", "ask-flags": "Flagged answers" };

/** An entry's title as the Library list shows it: "ARM · Describe…", with "General" left off (D-258). */
function crumbTitle(title: string): string {
  const { prefix, question } = titleParts(title);
  return prefix ? `${prefix} · ${question}` : question;
}

export function Breadcrumb() {
  const pathname = useAddress();
  const search = useSearchParams().toString();
  const shell = useShellState();
  const team = useTeamFeatures();
  const named = useCrumbName(pathname);
  const segments = pathname.split("/").filter(Boolean);
  const inRfp = segments[0] === "rfps" && segments.length > 2;
  const lite = shell.rfpViewChoice === "lite";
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
        ? shell.itemId === segment && shell.itemTitle
          ? crumbTitle(shell.itemTitle)
          : null
        : ((inContent && i > 0 ? CONTENT_SEGMENT_LABELS[segment] : undefined) ?? SEGMENT_LABELS[segment]);
    if (!label) return [];
    // "Compare" and "Changes from Word" have no page of their own: they name the page you're on, so they aren't links.
    const noPage = inContent && NO_PAGE.has(segment) && i === segments.length - 2;
    if (noPage) return [{ label, href: pathname, last: true }];
    return [{ label, href: `/${segments.slice(0, i + 1).join("/")}`, last: i === segments.length - 1 }];
  });
  if (inRfp && !settings) crumbs.push(...(lite ? liteRfpPlace : rfpPlace)(`/rfps/${segments[1]}`, segments.slice(2), search, team));
  // A page that names itself (an intake item) ends the crumb with its name.
  // The 404 names itself too; an address under no place starts from Today.
  if (named && !settings && !crumbs[crumbs.length - 1]?.last) {
    if (!crumbs.length) crumbs.push({ label: "Today", href: "/today", last: false });
    crumbs.push({ label: named, href: pathname, last: true });
  }
  // X-10 (rule 16): the crumb is always Place › (record) and is drawn on landing pages too; the view lives in the tab and title.
  if (crumbs.length === 0) return null;
  // Phones show only where you are, with a back link to the level above: a chain of truncated crumbs reads as nothing.
  // When the page's own segment has no crumb (an intake item), the last crumb is the level above
  // and stays on phones as the back link.
  const up = !crumbs[crumbs.length - 1].last;
  const parent = !up && crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
  // D-206: the crumb is led by its place's icon tile, as the rail and the page title are.
  const place = placeFor(`/${segments[0] ?? ""}`);
  // The RFP's full name, for the crumbs that take it over once its header has gone (D-285, D-294).
  const rfpFull = inRfp && shell.rfpId === segments[1] ? (shell.rfpFullName ?? shell.rfpName) : null;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1">
      {place && <IconTile icon={PLACE_ICONS[place]} neutral hue={PLACE_HUE[place]} size="xs" className="mr-1" />}
      {parent && (
        <Link href={parent.href} aria-label={`Back to ${parent.label}`} className="relative -ml-1 inline-grid size-7 shrink-0 place-items-center pointer-coarse:after:absolute pointer-coarse:after:-inset-2 rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring sm:hidden">
          <ChevronLeft aria-hidden className="size-4" />
        </Link>
      )}
      <ol className="flex min-w-0 items-center gap-1.5 text-table">
        {crumbs.map((crumb, i) => {
          // D-294: wider than a phone, the RFP's own crumb takes its full name once the header has gone, and the last crumb keeps
          // the page's whole: in a tight bar the name gives way, down to 2.5rem.
          const rfpCrumb = !crumb.last && !!rfpFull && crumb.href === `/rfps/${segments[1]}`;
          // Between the two, the stage's crumb steps aside: the stage bar right under the top bar names it.
          const stageCrumb = !crumb.last && !!rfpFull && i === crumbs.length - 2 && crumbs[i - 1]?.href === `/rfps/${segments[1]}`;
          return (
          <li key={`${i}:${crumb.href}`} className={cn("flex min-w-0 items-center gap-1.5", !crumb.last && !rfpCrumb && "shrink-0", rfpCrumb && "sm:[[data-rfp-title-out]_&]:min-w-10 sm:[[data-rfp-tucked]_&]:min-w-10", crumb.last && rfpFull && "sm:min-w-max", stageCrumb && "sm:[[data-rfp-title-out]_&]:hidden sm:[[data-rfp-tucked]_&]:hidden", !crumb.last && !(up && i === crumbs.length - 1) && "max-sm:hidden")}>
            {i > 0 && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-tertiary max-sm:hidden" />}
            {crumb.last ? (
              <span aria-current="page" className="truncate font-semibold text-foreground">
                {/* D-285: on a phone, once the RFP's name has scrolled away with its header (title-handoff.tsx) or the header has
                    tucked away (a 576-639px window), the crumb names the RFP as the header did, its full name; the views row under
                    it still says which view this is. */}
                {rfpFull ? (
                  <>
                    <span className="max-sm:[[data-rfp-title-out]_&]:hidden max-sm:[[data-rfp-tucked]_&]:hidden">{crumb.label}</span>
                    <span className="hidden max-sm:[[data-rfp-title-out]_&]:inline max-sm:[[data-rfp-tucked]_&]:inline">{rfpFull}</span>
                  </>
                ) : (
                  crumb.label
                )}
              </span>
            ) : (
              <Link
                href={crumb.href}
                className={cn(
                  "flex max-w-[16rem] min-w-0 items-center gap-1 rounded-xs text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring",
                  rfpCrumb && "sm:[[data-rfp-title-out]_&]:max-w-none sm:[[data-rfp-tucked]_&]:max-w-none",
                )}
              >
                {up && i === crumbs.length - 1 && <ChevronLeft aria-hidden className="-ml-1 size-4 shrink-0 sm:hidden" />}
                {rfpCrumb ? (
                  <>
                    <span className="truncate sm:[[data-rfp-title-out]_&]:hidden sm:[[data-rfp-tucked]_&]:hidden">{crumb.label}</span>
                    <span title={rfpFull ?? undefined} className="hidden truncate sm:[[data-rfp-title-out]_&]:inline sm:[[data-rfp-tucked]_&]:inline">{rfpFull}</span>
                  </>
                ) : (
                  <span className="truncate">{crumb.label}</span>
                )}
              </Link>
            )}
          </li>
          );
        })}
      </ol>
    </nav>
  );
}
