"use client";

import Link from "@/components/ui/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { saveMyRfpViewAction } from "@/app/settings/rfp-view-actions";
import { Check, ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { liteMoreViews, locateLiteTab, shownLiteTabs } from "./stages";
import { useTeamFeatures } from "@/components/shell/team-features-provider";
import { fadeMask, useTabStrip } from "./use-tab-strip";

const TAB =
  "flex h-10 pointer-coarse:h-11 pointer-coarse:min-w-11 shrink-0 snap-start items-center justify-center border-b-2 px-2 text-control font-medium whitespace-nowrap transition-colors duration-(--dur-1) outline-none focus-visible:focus-ring focus-visible:-outline-offset-2";

/**
 * D-516. Signet Lite's bar: five tabs, then Go or no-go apart, "More views", and a way back to Full. The tabs are
 * places over the same pages Full shows, so it never hides one: every other view is in the one "More views" menu,
 * grouped by tab, two presses away (gap review item 1). There is no second row of views. No stepper and no "the RFP is
 * here" dot: Start says where the RFP is, and the breadcrumb names the view on screen. Start carries one count, what it
 * lists for a person (`startCount`, upload-to-draft P2b), hidden at 0; the other tabs carry none until theirs is cheap.
 * On a phone the strip starts at the page gutter, and its scroll padding matches, so a tab snapped to the start is
 * never cut by the edge fade (Design MUST on #1120).
 */
export function LiteBar({ rfpId, status, has = {}, startCount = 0 }: { rfpId: string; status?: React.ReactNode; has?: { matrix?: boolean }; startCount?: number }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const [pending, start] = useTransition();
  const rest = pathname.split("/").slice(3).filter(Boolean);
  const { tab: active, sub: activeSub } = locateLiteTab(rest, search);
  const { navRef, line, fade } = useTabStrip(pathname, `${pathname}?${search}`);
  const team = useTeamFeatures();
  const more = liteMoreViews(has, active?.key, team);
  const tabs = shownLiteTabs(team);
  const path = tabs.filter((t) => !t.apart);
  const apart = tabs.filter((t) => t.apart);
  const tab = (t: (typeof tabs)[number]) => {
    const on = t.key === active?.key;
    return (
      <Link
        key={t.key}
        href={`/rfps/${rfpId}/${t.path}`}
        aria-current={on ? "page" : undefined}
        data-lite-tab={t.key}
        className={cn(TAB, on ? cn("text-foreground", line ? "border-transparent" : "border-foreground") : "border-transparent text-muted-foreground hover:text-foreground")}
      >
        {t.label}
        {t.key === "start" && startCount > 0 && <span className="ml-1.5 text-meta tabular-nums text-muted-foreground">{startCount.toLocaleString()}</span>}
      </Link>
    );
  };
  // DESIGN rule 7: never disabled; a second press while the first saves does nothing.
  const full = () =>
    !pending &&
    start(async () => {
      const saved = await saveMyRfpViewAction("full");
      if (saved.ok) router.refresh();
      else toast(saved.message);
    });
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-end gap-x-4 border-b border-border bg-surface px-4 @max-xl:sticky @max-xl:top-0 @max-xl:z-20 @xl:px-rfp">
        <div className="flex min-w-0 flex-auto items-end">
          <nav ref={navRef} aria-label="RFP" className={cn("relative -mb-px flex min-w-0 snap-x items-center gap-1 overflow-x-auto [scrollbar-width:none] @max-xl:-ml-4 @max-xl:scroll-pl-4 @max-xl:pl-4", fadeMask(fade))}>
            {path.map(tab)}
            {apart.length > 0 && <span aria-hidden className="mx-1.5 h-4 w-px shrink-0 bg-border" />}
            {apart.map(tab)}
            {line && (
              <span
                aria-hidden
                className={cn("pointer-events-none absolute bottom-0 left-0 h-0.5 bg-foreground", line.moved && "transition-[translate,width] duration-(--dur-3) ease-out-ui")}
                style={{ width: line.width, translate: `${line.left}px 0` }}
              />
            )}
          </nav>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  className="ml-2 flex h-10 shrink-0 items-center gap-1 px-2 text-control font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring data-popup-open:text-foreground pointer-coarse:h-11"
                />
              }
            >
              More views
              <ChevronDown aria-hidden className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto max-w-[min(20rem,calc(100vw-2rem))] min-w-56">
              {more.map((g, i) => (
                <DropdownMenuGroup key={g.tab.key}>
                  {i > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuLabel>{g.tab.label}</DropdownMenuLabel>
                  {g.views.map((v) => (
                    <DropdownMenuItem
                      key={v.path}
                      aria-current={v === activeSub ? "page" : undefined}
                      className={cn("justify-between gap-3 pointer-coarse:min-h-11", v === activeSub && "font-medium text-foreground")}
                      render={<Link href={`/rfps/${rfpId}/${v.path}`} />}
                    >
                      {v.liteLabel ?? v.label}
                      {v === activeSub && (
                        <span className="flex items-center gap-1 text-meta text-muted-foreground">
                          <Check aria-hidden className="size-3.5" />
                          You are here
                        </span>
                      )}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            onClick={full}
            aria-busy={pending || undefined}
            aria-label="Use Full: the stages and their views"
            className="ml-2 flex h-10 shrink-0 items-center px-2 text-control font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:focus-ring pointer-coarse:h-11"
          >
            Full
          </button>
        </div>
        {status && <div data-chain className="flex min-w-64 flex-1 basis-64 justify-end py-1.5 empty:hidden @max-xl:basis-full @max-xl:justify-start">{status}</div>}
      </div>
    </>
  );
}
