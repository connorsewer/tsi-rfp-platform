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
 * shadcn's ScrollArea (Radix), and its edges fade only where more suggestions lie past them; a
 * suggestion is a plain button with the app's button radius (`rounded-sm`; `full` is kept for state
 * pills), type scale and focus ring, with no medium weight.
 */
"use client";

import { useCallback, useEffect, useRef, useState, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Which edges have more suggestions past them. */
function overflow(el: HTMLElement): { start: boolean; end: boolean } {
  return { start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 };
}

const FADE = "16px";

/** R5: the empty state's suggested questions, one row that scrolls sideways and fades at an edge with more beyond it. */
export function Suggestions({ className, children, ...props }: ComponentProps<"div">) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const next = overflow(el);
    setEdges((e) => (e.start === next.start && e.end === next.end ? e : next));
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [measure]);
  const mask = `linear-gradient(to right, ${edges.start ? "transparent" : "black"}, black ${FADE}, black calc(100% - ${FADE}), ${edges.end ? "transparent" : "black"})`;
  return (
    <div ref={row} onScroll={measure} className="-my-1 w-full overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ maskImage: mask, WebkitMaskImage: mask }}>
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
        "h-7 shrink-0 rounded-sm border border-border px-2.5 text-table whitespace-nowrap text-muted-foreground transition-colors duration-(--dur-1) hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring",
        className,
      )}
      {...props}
    >
      {suggestion}
    </button>
  );
}
