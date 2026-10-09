"use client";

import { PanelLeft, Rows3, Rows4 } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/tsi/avatar";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { NAV_GROUPS, type NavItem, type RailCountKey } from "./nav";
import type { Density } from "./prefs";
import { PersonMenu } from "./person-menu";
import { ThemeMenu } from "./theme-menu";

export interface RailProps {
  counts: Record<RailCountKey, number>;
  actorName: string;
  /**
   * D-089. The person menu: their role and the act that signs them out (both null with sign-in
   * off), and whether they may start the practice over (A5-32). Without it the rail shows the name alone.
   */
  account?: { role: string | null; signOut: (() => Promise<void>) | null; superAdmin?: boolean };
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

/** docs/ui/pages/shell.md Rail: light, 224 px, collapses to 52 px with [. */
export function Rail({ counts, actorName, account, collapsed, density, onToggleCollapsed, onToggleDensity, onNavigate, inSheet }: RailProps) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const narrow = collapsed && !inSheet;

  return (
    <div className={cn("flex h-full flex-col gap-0.5 bg-surface-subtle px-2 py-3", !inSheet && "border-r border-border", narrow ? "w-[52px]" : "w-[224px]")}>
      {/* Design audit B10: the logo is the first link of the Main landmark, not loose content above it. */}
      <nav aria-label="Main" className="flex flex-col gap-0.5">
        <Link
          href="/today"
          onClick={onNavigate}
          className={cn("mb-2 flex h-7 items-center gap-2 rounded-sm px-2 focus-visible:focus-ring", narrow && "justify-center px-0")}
        >
          {narrow ? (
            <Image src="/brand/tsi-symbol.png" alt="TSI RFX, Today" width={18} height={18} className="size-[18px] object-contain" />
          ) : (
            <>
              <Image src="/brand/tsi-primary-black.png" alt="TSI" width={44} height={18} priority className="h-[18px] w-11 object-contain dark:hidden" />
              <Image src="/brand/TSI_Primary_White.png" alt="TSI" width={44} height={18} priority className="hidden h-[18px] w-11 object-contain dark:block" />
              <span className="border-l border-border-strong pl-2 text-meta text-muted-foreground">RFX</span>
            </>
          )}
        </Link>

        <div className="flex flex-col gap-0.5">
          {NAV_GROUPS.map((group, gi) => (
            <div key={group.label ?? gi} className="flex flex-col gap-0.5">
              {group.label && !narrow && <p className="px-2 pt-3 pb-1 text-label-xs font-medium text-tertiary">{group.label}</p>}
              {group.label && narrow && <div aria-hidden className="mx-2 my-2 h-px bg-border" />}
              <ul aria-label={group.label ?? "Work"} className="flex flex-col gap-0.5">
                {group.items.map((item) => {
                  const active = isActive(item, pathname, search);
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
                        "flex h-7 items-center gap-2 rounded-sm px-2 text-table text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
                        active && "bg-surface font-medium text-foreground shadow-raised ring-1 ring-border hover:bg-surface",
                        narrow && "justify-center px-0",
                      )}
                    >
                      <Icon aria-hidden className="size-4 shrink-0" />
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
        </div>
      </nav>

      <div className={cn("mt-auto flex items-center gap-2 border-t border-border px-1 pt-2 text-meta text-muted-foreground", narrow && "flex-col px-0")}>
        {account ? (
          <PersonMenu name={actorName} role={account.role} narrow={narrow} signOut={account.signOut} superAdmin={account.superAdmin} />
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
                    aria-label={density === "compact" ? "Use comfortable rows" : "Use compact rows"}
                    className="inline-grid size-7 place-items-center rounded-sm hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
                  />
                }
              >
                {density === "compact" ? <Rows3 aria-hidden className="size-4" /> : <Rows4 aria-hidden className="size-4" />}
              </TooltipTrigger>
              <TooltipContent side="top">
                {density === "compact" ? "Comfortable rows" : "Compact rows"} <KbdHint className="ml-1">⌘⇧D</KbdHint>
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
                    className="inline-grid size-7 place-items-center rounded-sm hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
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
