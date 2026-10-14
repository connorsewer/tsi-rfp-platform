"use client";

import { Compass, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { hintSeenAction, hintsOffAction } from "@/app/onboarding-actions";
import { TOUR_PARAM } from "@/lib/tour/steps";
import { cn } from "@/lib/utils";
import { useOptionalShellState } from "./shell-state";
import { Tip } from "@/components/tsi/tip";
import { TextLink } from "@/components/tsi/text-link";

/**
 * D-131. The first time someone opens a place's landing page, one line says what it's for. "Show me"
 * opens that page's tour card and retires that line. Audit 6 P4: closing a line retires every page's
 * line, so someone who knows the app closes one, not five.
 *
 * D-197 (DESIGN.md rule 1): the line retires on its own once seen, a second after it first shows, so a
 * bounce doesn't count and the next visit is clean. It sits under the title row (PageHeader), never
 * as a banner above it, and never inside an RFP: there the More menu has "How this stage works".
 */
export function PageHint({ className }: { className?: string }) {
  const shell = useOptionalShellState();
  const touring = useSearchParams().has(TOUR_PARAM);
  const [closed, setClosed] = useState<string[]>([]);
  const [off, setOff] = useState(false);
  const hint = shell?.onboarding.hint;
  const id = hint && !touring && !off && !closed.includes(hint.id) ? hint.id : null;
  // Seen once is seen: marked on the server, still drawn for the rest of this visit.
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => void hintSeenAction(id), 1000);
    return () => clearTimeout(t);
  }, [id]);
  if (!id || !hint) return null;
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
        <TextLink inline href={hint.href} onClick={retire} className="shrink-0">
          Show me
        </TextLink>
      )}
      <Tip text={"Hide these notes on every page"}><button type="button" onClick={closeAll} aria-label="Hide these notes on every page" className="inline-grid size-6 shrink-0 place-items-center rounded-sm outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring">
        <X aria-hidden className="size-3.5" />
      </button></Tip>
    </p>
  );
}
