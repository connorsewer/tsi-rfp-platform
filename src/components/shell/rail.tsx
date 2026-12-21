"use client";

import { LateMark } from "@/components/tsi/deadline-chip";
import { CircleHelp, PanelLeft, Rows3, Rows4 } from "lucide-react";
import Link from "@/components/ui/link";
import { useSearchParams } from "next/navigation";
import { useAddress } from "@/components/shell/address";
import { useEffect, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { SignetMark } from "@/components/brand/signet-mark";
import { TsiSymbol } from "@/components/brand/tsi-logo";
import { Avatar } from "@/components/tsi/avatar";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { IconTile } from "@/components/tsi/icon-tile";
import { PLACE_HUE } from "@/lib/design/identity";
import { NAV_GROUPS, type NavItem, type RailCountKey } from "./nav";
import { useTeamFeatures } from "@/components/policy/policy-provider";
import { isTeamPlace } from "@/lib/shell/team-features";
import { RAIL_GROUPS, WAITING_WORDS } from "@/lib/shell/nav";
import type { RailRfp } from "@/lib/shell/rail-rfps";
import type { RailConversation } from "@/lib/shell/state";
import type { Density } from "./prefs";
import { PersonMenu } from "./person-menu";
import { hasNew, SEEN_EVENT, seenDay } from "@/lib/shell/whats-new-seen";
import { LATEST_NEW } from "@/lib/tour/whats-new";
import { ThemeMenu } from "./theme-menu";

export interface RailProps {
  counts: Record<RailCountKey, number>;
  /** The person's RFPs and Ask conversations, under the places. Each group shows only with rows, and only in the expanded rail. */
  rfps?: RailRfp[];
  /** The RFPs are every live one (a super admin's), so the group is "Live RFPs", not "Your RFPs". */
  rfpsAll?: boolean;
  conversations?: RailConversation[];
  actorName: string;
  /**
   * D-089. The person menu: their role and the act that signs them out (both null with sign-in
   * off), and whether they may start the practice over. Without it the rail shows the name alone.
   */
  account?: { role: string | null; signOut: (() => Promise<void>) | null; superAdmin?: boolean; canViewAsWriter?: boolean; viewAs?: boolean; latestNew?: string };
  collapsed: boolean;
  density: Density;
  onToggleCollapsed?: () => void;
  onToggleDensity?: () => void;
  onNavigate?: () => void;
  /** In the mobile sheet the rail is always expanded and has no collapse control. */
  inSheet?: boolean;
}

function isActive(item: NavItem, pathname: string, search: string) {
  if (item.match) return item.match(pathname, search);
  const path = item.href.split("?")[0];
  return pathname === path || pathname.startsWith(`${path}/`) || (path === "/today" && (pathname === "/" || pathname === "/work"));
}

/** docs/ui/pages/shell.md Rail: on the canvas, 216 px, collapses to 52 px with [ (D-206: no edge of its own; the work panel beside it has one). */
export function Rail({ counts, rfps = [], rfpsAll = false, conversations = [], actorName, account, collapsed, density, onToggleCollapsed, onToggleDensity, onNavigate, inSheet }: RailProps) {
  const pathname = useAddress();
  const search = useSearchParams().toString();
  const team = useTeamFeatures();
  const narrow = collapsed && !inSheet;
  // One aria-current in Main. On an RFP with a row of its own, the row is current and the RFPs place isn't.
  const onRfp = /^\/rfps\/([^/]+)/.exec(pathname)?.[1] ?? null;
  const rowRfp = !narrow && onRfp && rfps.some((r) => r.id === onRfp) ? onRfp : null;

  return (
    <div className={cn("flex h-full min-h-0 flex-col gap-0.5 bg-canvas px-2 py-3", narrow ? "w-[52px]" : "w-rail")}>
      {/* The logo is the first link of the Main landmark, not loose content above it. */}
      <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
        <Link
          href="/today"
          onClick={onNavigate}
          className={cn("mb-1 flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-2 rounded-sm px-2 focus-visible:focus-ring", narrow && "justify-center px-0")}
        >
          {narrow ? (
            <SignetMark label="Signet, Today" className="size-[18px]" />
          ) : (
            <>
              <SignetMark className="size-[18px]" />
              <span className="text-body font-semibold tracking-[-0.03em] text-foreground">Signet</span>
            </>
          )}
        </Link>
        {/* Whose workspace this is (D-227): TSI's own symbol under the Signet logo, opening Settings › Organization. */}
        <Tooltip>
          <TooltipTrigger
            render={
              <Link
                href="/settings#organization"
                onClick={onNavigate}
                aria-label={narrow ? "TSI, organization settings" : undefined}
                className={cn("mb-2 flex h-10 shrink-0 items-center gap-2 rounded-sm border-b border-border px-2 pb-1 hover:bg-surface-hover focus-visible:focus-ring", narrow && "mb-3 h-11 justify-center px-0 pb-2")}
              />
            }
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-sm bg-surface ring-1 ring-border">
              <TsiSymbol className="w-3" />
            </span>
            {!narrow && (
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-table font-medium text-foreground">TSI</span>
                <span className="truncate text-label-xs text-tertiary">RFP responses</span>
              </span>
            )}
          </TooltipTrigger>
          <TooltipContent side="right">TSI organization settings</TooltipContent>
        </Tooltip>

        {/* The places and groups scroll; the logo and footer stay. The scroller spans the rail's padding, so a focus ring (2 px out, 2 px offset) is never clipped (DESIGN.md Colors). */}
        <div className="-mx-2 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-1">
          {NAV_GROUPS.map((group, gi) => (
            <div key={group.label ?? gi} className="flex flex-col gap-0.5">
              {group.label && !narrow && <p className="px-2 pt-3 pb-1 text-label-xs font-medium text-tertiary">{group.label}</p>}
              {group.label && narrow && <div aria-hidden className="mx-2 my-2 h-px bg-border" />}
              <ul aria-label={group.label ?? "Work"} className="flex flex-col gap-0.5">
                {group.items.filter((item) => team || !isTeamPlace(item.href)).map((item) => {
                  const active = !(rowRfp && item.href === "/rfps") && isActive(item, pathname, search);
                  const count = item.count ? counts[item.count] : undefined;
                  const showCount = count !== undefined && (count > 0 || item.count === "review");
                  const Icon = item.icon;
                  const link = (
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? "page" : undefined}
                      aria-label={narrow ? `${item.label}${showCount ? `, ${count}` : ""}` : undefined}
                      className={cn(
                        "flex h-8 pointer-coarse:h-11 items-center gap-2 rounded-sm px-1.5 text-control text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
                        active && "bg-surface font-medium text-foreground shadow-raised ring-1 ring-border hover:bg-surface forced-colors:outline forced-colors:outline-1",
                        narrow && "justify-center px-0",
                      )}
                    >
                      <IconTile icon={Icon} neutral hue={PLACE_HUE[item.place]} size="xs" />
                      {!narrow && <span className="truncate">{item.label}</span>}
                      {!narrow && showCount && (
                        <span className={cn("ml-auto text-meta tabular-nums", item.mine && count! > 0 ? "font-semibold text-foreground" : "text-tertiary")}>{count}</span>
                      )}
                    </Link>
                  );
                  return (
                    <li key={item.href}>
                      {narrow ? (
                        <Tooltip>
                          <TooltipTrigger render={link} />
                          <TooltipContent side="right">
                            {item.label}
                            {showCount ? ` · ${count}` : ""}
                          </TooltipContent>
                        </Tooltip>
                      ) : (
                        link
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
          {!narrow && rfps.length > 0 && (
            <RailGroup label={rfpsAll ? RAIL_GROUPS.allRfps : RAIL_GROUPS.rfps}>
              {rfps.map((r) => (
                <RailRow key={r.id} href={`/rfps/${r.id}`} name={r.name} meta={r.due} late={r.late} mine={r.mine} waiting={r.waiting} current={r.id === rowRfp} onNavigate={onNavigate} />
              ))}
            </RailGroup>
          )}
          {!narrow && conversations.length > 0 && (
            <RailGroup label={RAIL_GROUPS.conversations}>
              {conversations.map((c) => (
                // A conversation opens in the dock and the page stays where it is.
                <RailRow key={c.id} href={withAsk(pathname, search, c.id)} name={c.title} waiting={c.waiting} scroll={false} onNavigate={onNavigate} />
              ))}
            </RailGroup>
          )}
        </div>
      </nav>

      {/* D-345: Help sits above the person, apart from the places, and stays put however long the lists above grow. */}
      <HelpLink narrow={narrow} active={pathname === "/help"} latest={account?.latestNew ?? LATEST_NEW} onNavigate={onNavigate} />
      <div className={cn("mt-auto flex items-center gap-2 border-t border-border px-1 pt-2 text-meta text-muted-foreground", narrow && "flex-col px-0")}>
        {account ? (
          <PersonMenu name={actorName} role={account.role} narrow={narrow} signOut={account.signOut} superAdmin={account.superAdmin} canViewAsWriter={account.canViewAsWriter} viewAs={account.viewAs} />
        ) : (
          <>
            <Avatar name={actorName} size="md" decorative />
            {!narrow && <span className="min-w-0 flex-1 truncate" title="Every act you record names you">{actorName}</span>}
            {narrow && <span className="sr-only">Signed in as {actorName}</span>}
          </>
        )}
        <div className={cn("flex items-center", narrow && "flex-col gap-2")}>
          <ThemeMenu />
          {onToggleDensity && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={onToggleDensity}
                    aria-label={density === "compact" ? "Row density: Compact. Switch to comfortable" : "Row density: Comfortable. Switch to compact"}
                    className="inline-grid size-7 pointer-coarse:size-11 place-items-center rounded-sm hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
                  />
                }
              >
                {density === "compact" ? <Rows3 aria-hidden className="size-4" /> : <Rows4 aria-hidden className="size-4" />}
              </TooltipTrigger>
              <TooltipContent side="top">
                {density === "compact" ? "Row density: Compact. Switch to comfortable" : "Row density: Comfortable. Switch to compact"} <KbdHint className="ml-1">⌘⇧D</KbdHint>
              </TooltipContent>
            </Tooltip>
          )}
          {onToggleCollapsed && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    onClick={onToggleCollapsed}
                    aria-label={collapsed ? "Expand the rail" : "Collapse the rail"}
                    aria-expanded={!collapsed}
                    className="inline-grid size-7 pointer-coarse:size-11 place-items-center rounded-sm hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
                  />
                }
              >
                <PanelLeft aria-hidden className="size-4" />
              </TooltipTrigger>
              <TooltipContent side="top">
                {collapsed ? "Expand" : "Collapse"} <KbdHint className="ml-1">[</KbdHint>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </div>
  );
}

/** The page as it is, with `ask` naming the conversation (keep-dock.ts reads it; `askv` keeps Ask's size). */
function withAsk(pathname: string, search: string, id: string): string {
  const q = new URLSearchParams(search);
  q.set("ask", id);
  return `${pathname}?${q.toString()}`;
}

/** Help, with a dot while What is new has a line newer than this browser last saw (or nothing is stored yet). */
function HelpLink({ narrow, active, latest, onNavigate }: { narrow: boolean; active: boolean; latest: string; onNavigate?: () => void }) {
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    const check = () => setFresh(hasNew(seenDay(), latest));
    check();
    window.addEventListener(SEEN_EVENT, check);
    window.addEventListener("storage", check);
    return () => {
      window.removeEventListener(SEEN_EVENT, check);
      window.removeEventListener("storage", check);
    };
  }, [latest]);
  const name = fresh ? "Help, new changes" : "Help";
  const link = (
    <Link
      href="/help"
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      aria-label={narrow || fresh ? name : undefined}
      className={cn(
        "relative mb-1 flex h-8 shrink-0 pointer-coarse:h-11 items-center gap-2 rounded-sm px-1.5 text-control text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
        active && "bg-surface font-medium text-foreground shadow-raised ring-1 ring-border hover:bg-surface forced-colors:outline forced-colors:outline-1",
        narrow && "justify-center px-0",
      )}
    >
      <IconTile icon={CircleHelp} neutral hue="slate" size="xs" />
      {!narrow && <span className="truncate">Help</span>}
      {fresh && <span aria-hidden className={cn("size-2 rounded-full bg-activity", narrow ? "absolute top-1 right-2" : "ml-auto")} />}
    </Link>
  );
  if (!narrow) return link;
  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipContent side="right">{name}</TooltipContent>
    </Tooltip>
  );
}

function RailGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <p className="px-2 pt-3 pb-1 text-label-xs font-medium text-tertiary">{label}</p>
      <ul aria-label={label} className="flex flex-col gap-0.5">
        {children}
      </ul>
    </div>
  );
}

/**
 * A truncated name gets its full words as a tooltip; one that fits doesn't. Measured as the pointer or focus arrives, so nothing runs per render.
 * The title is set on the element on purpose, not through state: whether a name is cut depends on layout, which React can't know at render.
 */
function fullNameWhenCut(e: PointerEvent<HTMLAnchorElement> | FocusEvent<HTMLAnchorElement>) {
  const link = e.currentTarget;
  const text = link.querySelector<HTMLElement>("[data-rail-name]");
  if (!text) return;
  if (text.scrollWidth > text.clientWidth) link.title = text.textContent ?? "";
  else link.removeAttribute("title");
}

/**
 * One row in "Your RFPs" or "Conversations". A link and nothing else. The blue dot
 * is the rail's one marker: something here is the person's to do now. Its words are the Ask
 * button's, so the row reads "Denver Health, Today, something is waiting for you".
 */
function RailRow({
  href,
  name,
  meta,
  late = false,
  mine = false,
  waiting,
  current,
  scroll,
  onNavigate,
}: {
  href: string;
  name: string;
  meta?: string | null;
  /** D-332: the rail's late mark is the bare word "Late", so a long name keeps its one line; `meta` says the days to a screen reader. */
  late?: boolean;
  /** D-355: the RFP is the person's own, so its late mark is blue (rule 3). */
  mine?: boolean;
  waiting: boolean;
  current?: boolean;
  scroll?: boolean;
  onNavigate?: () => void;
}) {
  return (
    <li>
      <Link
        href={href}
        scroll={scroll}
        onClick={onNavigate}
        onPointerEnter={fullNameWhenCut}
        onFocus={fullNameWhenCut}
        aria-current={current ? "page" : undefined}
        aria-label={[name, meta, waiting && WAITING_WORDS].filter(Boolean).join(", ")}
        className={cn(
          "flex h-8 pointer-coarse:h-11 items-center gap-2 rounded-sm px-1.5 text-control text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
          current && "bg-surface font-medium text-foreground shadow-raised ring-1 ring-border hover:bg-surface forced-colors:outline forced-colors:outline-1",
        )}
      >
        <span aria-hidden className="grid size-4 shrink-0 place-items-center">
          {waiting && <span data-waiting className="size-1.5 rounded-full bg-activity" />}
        </span>
        <span data-rail-name className="min-w-0 flex-1 truncate">
          {name}
        </span>
        {late && meta ? <LateMark bare size="sm" words={meta} mine={mine} /> : meta && <span className="shrink-0 text-meta text-tertiary tabular-nums">{meta}</span>}
      </Link>
    </li>
  );
}
