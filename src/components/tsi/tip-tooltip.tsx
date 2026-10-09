"use client";

import type { ReactElement, ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Tip's client half: the shared tooltip on the element it is handed (see tip.tsx). */
export function TipTooltip({ text, side, children }: { text: ReactNode; side: "top" | "bottom" | "left" | "right"; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} className="max-w-xs text-meta whitespace-pre-line">
        {text}
      </TooltipContent>
    </Tooltip>
  );
}
