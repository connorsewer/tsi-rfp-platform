"use client";

import { Compass, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { hintSeenAction, hintsOffAction } from "@/app/onboarding-actions";
import { TOUR_PARAM } from "@/lib/tour/steps";
import { cn } from "@/lib/utils";
import { useOptionalShellState } from "./shell-state";
import { Tip } from "@/components/tsi/tip";

/**
 * D-131. The first time someone opens a page, one line says what it's for. "Show me" opens that
 * page's tour card and retires that line. Audit 6 P4: closing a line retires every page's line,
 * so someone who knows the app closes one, not five.
 *
 * DESIGN.md Page frame (audit C5): the line sits under the title row, inside the page, never as a
 * banner above the header. PageHeader and the RFP header place it with `under`; the app shell's
 * older mount above the page renders nothing and goes in that file's next window.
 */
export function PageHint({ under = false, className }: { under?: boolean; className?: string }) {
  const shell = useOptionalShellState();
  const touring = useSearchParams().has(TOUR_PARAM);
  const [closed, setClosed] = useState<string[]>([]);
  const [off, setOff] = useState(false);
  const hint = shell?.onboarding.hint;
  if (!under || !hint || touring || off || closed.includes(hint.id)) return null;
  const retire = () => {
    setClosed((xs) => [...xs, hint.id]);
    void hintSeenAction(hint.id);
  };
  const closeAll = () => {
    setOff(true);
    void hintsOffAction();
  };
  return (
    <p role="note" className={cn("flex min-w-0 items-center gap-1.5 text-table text-muted-foreground", className)}>
      <Compass aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 text-pretty">{hint.text}</span>
      {hint.href && (
        <Link href={hint.href} onClick={retire} className="shrink-0 rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
          Show me
        </Link>
      )}
      <Tip text={"Hide these notes on every page"}><button type="button" onClick={closeAll} aria-label="Hide these notes on every page" className="inline-grid size-6 shrink-0 place-items-center rounded-sm outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
        <X aria-hidden className="size-3.5" />
      </button></Tip>
    </p>
  );
}
