"use client";

import { Search } from "lucide-react";
import { toast } from "sonner";
import { KbdHint } from "@/components/tsi/kbd-hint";

/** ⌘K lands in Wave 2 (WO-UI-20). The trigger is in place so the top bar doesn't change shape later. */
export function PaletteTrigger() {
  return (
    <button
      type="button"
      onClick={() => toast("Search across RFPs, answers and acts arrives with the command palette. Press ? for shortcuts.")}
      className="hidden h-7 w-[280px] items-center gap-2 rounded-sm border border-border bg-surface-subtle px-2 text-[13px] text-tertiary hover:border-border-strong md:flex"
    >
      <Search aria-hidden className="size-4" />
      <span>Search RFPs, answers, acts</span>
      <KbdHint className="ml-auto">⌘K</KbdHint>
    </button>
  );
}
