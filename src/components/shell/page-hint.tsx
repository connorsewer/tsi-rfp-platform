"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { guideShownAction, hintsOffAction } from "@/app/onboarding-actions";
import { PLACE_HUE } from "@/lib/design/identity";
import { placeFor } from "@/lib/shell/nav";
import { TOUR_PARAM } from "@/lib/tour/steps";
import { cn } from "@/lib/utils";
import { IconTile } from "@/components/tsi/icon-tile";
import { TextLink } from "@/components/tsi/text-link";
import { useAddress } from "./address";
import { PLACE_ICONS } from "./nav";
import { useOptionalShellState } from "./shell-state";

/**
 * D-131, D-206 (DESIGN.md rule 1). The guidance strip: on a place's landing page, one `blue-soft`
 * line under the title row says what the place is for, led by the place's icon tile, with "Take the
 * tour" and Hide. It stays until the person presses Hide, which hides every page's strip (someone who
 * knows the app hides one, not seven), and for 14 days at most from when the first one showed them
 * (src/lib/tour/hints.ts). Never inside an RFP: there the More menu has "How this stage works".
 */
export function PageHint({ className }: { className?: string }) {
  const shell = useOptionalShellState();
  const touring = useSearchParams().has(TOUR_PARAM);
  const pathname = useAddress();
  const [off, setOff] = useState(false);
  const hint = shell?.onboarding.hint;
  const id = hint && !touring && !off ? hint.id : null;
  // The first strip that stays a second starts the person's 14 days; a bounce doesn't.
  useEffect(() => {
    if (!id) return;
    const t = setTimeout(() => void guideShownAction(), 1000);
    return () => clearTimeout(t);
  }, [id]);
  if (!id || !hint) return null;
  const place = placeFor(pathname) ?? "today";
  const hide = () => {
    setOff(true);
    void hintsOffAction();
  };
  return (
    <div role="note" className={cn("flex min-w-0 items-center gap-2.5 rounded-sm bg-blue-soft py-1.5 pr-1.5 pl-2 text-table text-foreground", className)}>
      <IconTile icon={PLACE_ICONS[place]} neutral hue={PLACE_HUE[place]} size="xs" className="bg-surface" />
      <p className="min-w-0 flex-1 text-pretty">
        {hint.text}
        {hint.href && (
          <>
            {" "}
            <TextLink href={hint.href} className="font-medium whitespace-nowrap text-blue-text underline">
              Take the tour
            </TextLink>
          </>
        )}
      </p>
      <button type="button" onClick={hide} className="h-7 pointer-coarse:h-11 shrink-0 rounded-sm px-2 text-meta font-medium text-muted-foreground outline-none hover:bg-surface/60 hover:text-foreground focus-visible:focus-ring">
        Hide
      </button>
    </div>
  );
}
