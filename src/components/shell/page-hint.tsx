"use client";

import { Compass, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { hintSeenAction, hintsOffAction } from "@/app/onboarding-actions";
import { TOUR_PARAM } from "@/lib/tour/steps";
import { useShellState } from "./shell-state";

/**
 * D-131. The first time someone opens a page, one line under the top bar says what it's for.
 * "Show me" opens that page's tour card and retires that line. Audit 6 P4: closing a line
 * retires every page's line, so someone who knows the app closes one, not five.
 */
export function PageHint() {
  const { onboarding } = useShellState();
  const touring = useSearchParams().has(TOUR_PARAM);
  const [closed, setClosed] = useState<string[]>([]);
  const [off, setOff] = useState(false);
  const hint = onboarding.hint;
  if (!hint || touring || off || closed.includes(hint.id)) return null;
  const retire = () => {
    setClosed((xs) => [...xs, hint.id]);
    void hintSeenAction(hint.id);
  };
  const closeAll = () => {
    setOff(true);
    void hintsOffAction();
  };
  return (
    <div role="note" className="flex shrink-0 items-center gap-2 border-b border-border bg-surface-subtle px-4 py-1.5 text-table lg:px-5">
      <Compass aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 text-pretty text-muted-foreground">{hint.text}</span>
      {hint.href && (
        <Link href={hint.href} onClick={retire} className="shrink-0 rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
          Show me
        </Link>
      )}
      <button type="button" onClick={closeAll} aria-label="Hide these notes on every page" title="Hide these notes on every page" className="-mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
