/**
 * Adapted from AI Elements' Suggestion (https://github.com/vercel/ai-elements,
 * packages/elements/src/suggestion.tsx).
 *
 * Copyright 2023 Vercel, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * Modified for TSI RFX (see NOTICE in this folder): the row scrolls natively instead of through
 * shadcn's ScrollArea (Radix), with shadcn's own `scroll-fade-x` (already in the app's CSS) fading an
 * edge only where more suggestions lie past it; a
 * suggestion is a plain button with the app's button radius (`rounded-sm`; `full` is kept for state
 * pills), type scale and focus ring, with no medium weight; one longer than the pane wraps its words
 * rather than run past the edge (Today's name an RFP).
 */
"use client";

import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** The empty state's suggested questions, one row that scrolls sideways and fades at an edge with more beyond it. */
export function Suggestions({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div className="-my-1 w-full overflow-x-auto py-1 scroll-fade-x [--scroll-fade-size:--spacing(4)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div className={cn("flex w-max flex-nowrap items-center gap-1.5", className)} {...props}>
        {children}
      </div>
    </div>
  );
}

export function Suggestion({ suggestion, onPick, className, ...props }: Omit<ComponentProps<"button">, "onClick"> & { suggestion: string; onPick: (suggestion: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onPick(suggestion)}
      className={cn(
        "min-h-7 max-w-full shrink-0 rounded-sm border border-border px-2.5 py-1 text-left text-table text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
        className,
      )}
      {...props}
    >
      {suggestion}
    </button>
  );
}
