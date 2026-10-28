"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { applyThemeChoice, isThemeChoice, readThemeChoice, THEME_CHOICES, THEME_KEY, type ThemeChoice } from "./theme";
import { Tip } from "@/components/tsi/tip";

const LABEL: Record<ThemeChoice, string> = { system: "System", light: "Light", dark: "Dark" };
const ICON = { system: Monitor, light: Sun, dark: Moon } as const;
const CHANGED = "tsi-theme-change";

function subscribe(notify: () => void) {
  const onStorage = (e: StorageEvent) => e.key === THEME_KEY && notify();
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGED, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGED, notify);
  };
}

/** Rail footer: System, Light or Dark (DESIGN.md Themes). Saved per browser in localStorage. */
export function ThemeMenu({ className }: { className?: string }) {
  const choice = useSyncExternalStore(subscribe, readThemeChoice, () => "system" as const);
  const Icon = ICON[choice];

  function choose(value: unknown) {
    if (!isThemeChoice(value)) return;
    applyThemeChoice(value);
    window.dispatchEvent(new Event(CHANGED));
  }

  return (
    <DropdownMenu>
      <Tip text={"Theme"}><DropdownMenuTrigger
        aria-label={`Theme: ${LABEL[choice]}`}
        className={cn("inline-grid size-7 pointer-coarse:size-11 place-items-center rounded-sm hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring data-popup-open:bg-surface-hover", className)}
      >
        <Icon aria-hidden className="size-4" />
      </DropdownMenuTrigger></Tip>
      <DropdownMenuContent side="top" align="start" className="w-36">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Theme</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={choice} onValueChange={choose}>
            {THEME_CHOICES.map((c) => {
              const ItemIcon = ICON[c];
              return (
                <DropdownMenuRadioItem key={c} value={c} closeOnClick>
                  <ItemIcon aria-hidden className="text-muted-foreground" />
                  {LABEL[c]}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
