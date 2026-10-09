"use client";

import { BookOpenText, CircleHelp, Compass, LogOut, Map as MapIcon, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { resetOnboardingAction } from "@/app/onboarding-actions";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/tsi/avatar";
import { TOUR_START } from "@/lib/tour/steps";
import { withGuide } from "@/lib/tour/guide";
import { cn } from "@/lib/utils";
import { usePalette } from "./palette-context";
import { PlatformKeys } from "@/components/tsi/kbd-hint";
import { Tip } from "@/components/tsi/tip";

/**
 * D-089. Rail footer: who the person is, their role, and Sign out when each person signs in.
 * A5-32: help, the tour, the welcome and (for a super admin) a fresh practice RFP live here too,
 * so they aren't found only through ⌘K. With sign-in off it shows the same, without a role or Sign out.
 */
export function PersonMenu({
  name,
  role,
  narrow,
  signOut,
  superAdmin = false,
}: {
  name: string;
  /** The role in words; null with sign-in off. */
  role: string | null;
  narrow: boolean;
  signOut: (() => Promise<void>) | null;
  /** Offers "Start the practice over". */
  superAdmin?: boolean;
}) {
  const router = useRouter();
  const palette = usePalette();
  // D-131: the welcome, the tour and the page notes, from the start, for this person only.
  const startOver = async () => {
    await resetOnboardingAction();
    router.push("/today");
    router.refresh();
  };
  return (
    <DropdownMenu>
      <Tip text={"Every act you record names you"}><DropdownMenuTrigger
        aria-label={signOut ? `Signed in as ${name}. Account menu` : `${name}. Help and account menu`}
        className={cn(
          "flex min-w-0 items-center gap-2 rounded-sm text-left hover:text-foreground focus-visible:focus-ring data-popup-open:text-foreground",
          narrow ? "justify-center" : "-ml-1 flex-1 px-1 py-0.5 hover:bg-surface-hover data-popup-open:bg-surface-hover",
        )}
      >
        <Avatar name={name} size="md" decorative />
        {!narrow && <span className="min-w-0 flex-1 truncate">{name}</span>}
      </DropdownMenuTrigger></Tip>
      <DropdownMenuContent side="top" align="start" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="truncate text-foreground">{name}</span>
            {role && <span className="font-normal">{role}</span>}
          </DropdownMenuLabel>
          <DropdownMenuItem onClick={() => palette.setOpen(true)}>
            <CircleHelp aria-hidden className="text-muted-foreground" />
            Help
            <DropdownMenuShortcut>
              <PlatformKeys>⌘K</PlatformKeys>
            </DropdownMenuShortcut>
          </DropdownMenuItem>
          {/* D-173: the map of the whole process, over whatever page is open. */}
          <DropdownMenuItem onClick={() => router.push(withGuide(window.location.pathname, window.location.search, true), { scroll: false })}>
            <BookOpenText aria-hidden className="text-muted-foreground" />
            How the app works
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => router.push(TOUR_START)}>
            <MapIcon aria-hidden className="text-muted-foreground" />
            Take the tour
          </DropdownMenuItem>
          {superAdmin && (
            <DropdownMenuItem onClick={() => router.push("/today?practice=new")}>
              <RotateCcw aria-hidden className="text-muted-foreground" />
              Start the practice over
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => void startOver()}>
            <Compass aria-hidden className="text-muted-foreground" />
            Show the welcome again
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {signOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onClick={() => void signOut()}>
                <LogOut aria-hidden className="text-muted-foreground" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
