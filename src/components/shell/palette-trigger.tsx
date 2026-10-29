"use client";

import { Search } from "lucide-react";
import { KbdHint } from "@/components/tsi/kbd-hint";
import { usePalette } from "./palette-context";

/** The top bar's ⌘K button (shell.md). The palette itself lives in the app shell. */
export function PaletteTrigger() {
  const { setOpen } = usePalette();
  return (
    <>
      {/* A phone gets the search too. */}
      <button
        type="button"
        data-tour="search"
        onClick={() => setOpen(true)}
        aria-label="Search or jump to"
        className="relative inline-grid size-9 place-items-center rounded-sm pointer-coarse:after:absolute pointer-coarse:after:-inset-1 text-muted-foreground outline-none hover:bg-surface-hover focus-visible:focus-ring md:hidden"
      >
        <Search aria-hidden className="size-4" />
      </button>
      <button
        type="button"
        data-tour="search"
        onClick={() => setOpen(true)}
        aria-keyshortcuts="Meta+K Control+K"
        className="hidden h-7 w-[240px] items-center gap-2 rounded-sm border border-border bg-surface-subtle px-2 text-table text-tertiary outline-none hover:border-border-strong focus-visible:focus-ring md:flex"
      >
        <Search aria-hidden className="size-4" />
        <span className="truncate">Search or jump to…</span>
        <KbdHint className="ml-auto">⌘K</KbdHint>
      </button>
    </>
  );
}
