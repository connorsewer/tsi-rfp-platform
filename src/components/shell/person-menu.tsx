"use client";

import { LogOut } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/tsi/avatar";
import { cn } from "@/lib/utils";

/**
 * D-089. Rail footer when each person signs in: who they are, their role, and Sign out. With
 * sign-in off the rail shows the name alone, as before.
 */
export function PersonMenu({ name, role, narrow, signOut }: { name: string; role: string; narrow: boolean; signOut: () => Promise<void> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Signed in as ${name}. Account menu`}
        className={cn(
          "flex min-w-0 items-center gap-2 rounded-sm text-left hover:text-foreground focus-visible:focus-ring data-popup-open:text-foreground",
          narrow ? "justify-center" : "-ml-1 flex-1 px-1 py-0.5 hover:bg-surface-hover data-popup-open:bg-surface-hover",
        )}
      >
        <Avatar name={name} size="md" decorative />
        {!narrow && <span className="min-w-0 flex-1 truncate">{name}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="truncate text-foreground">{name}</span>
            <span className="font-normal">{role}</span>
          </DropdownMenuLabel>
          <DropdownMenuItem onClick={() => void signOut()}>
            <LogOut aria-hidden className="text-muted-foreground" />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
