/**
 * Adapted from AI Elements' Shimmer (https://github.com/vercel/ai-elements,
 * packages/elements/src/shimmer.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): the sweep runs through the Web Animations API
 * instead of `motion`, which the app doesn't depend on; it doesn't run under reduced motion or forced colours; the
 * band is a highlight in the foreground colour over the line's own, so the words never drop below
 * their contrast and carry no verdict hue; the band's width follows the words, as the original's does.
 */
"use client";

import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { usePulse } from "./pulse";

/** Reduced motion, or forced colours (Windows High Contrast), where the clipped background drops and the words would vanish. */
const STILL = "(prefers-reduced-motion: reduce), (forced-colors: active)";

function subscribe(changed: () => void) {
  const query = window.matchMedia(STILL);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

/** Whether the words should sit still: reduced motion or forced colours. The server, which can't know, says yes, so nothing sweeps before hydration. */
export function useStill(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(STILL).matches, () => true);
}

/** The band's half-width per character, in px (the original's `spread`). */
const SPREAD = 2;

/**
 * DESIGN.md Motion: a light band sweeps across live status words ("Reading Plan & assign")
 * while Ask works, and nothing else. It is the screen's one pulse, so it goes only on status text
 * that changes as work goes on, never on content that exists. Under reduced motion or forced
 * colours the words sit still in the line's own colour.
 */
export function Shimmer({ children, className, duration = 2000 }: { children: string; className?: string; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useStill();

  useEffect(() => {
    const el = ref.current;
    if (still || !el || typeof el.animate !== "function") return;
    const sweep = el.animate([{ backgroundPosition: "100% center" }, { backgroundPosition: "0% center" }], { duration, easing: "linear", iterations: Infinity });
    return () => sweep.cancel();
  }, [still, duration]);
  usePulse(ref, !still);

  if (still) return <span className={className}>{children}</span>;
  return (
    <span
      ref={ref}
      data-pulse
      className={cn("inline-block bg-clip-text text-transparent [background-repeat:no-repeat,padding-box] bg-[length:250%_100%,auto]", className)}
      style={
        {
          "--spread": `${children.length * SPREAD}px`,
          backgroundImage: "linear-gradient(90deg, #0000 calc(50% - var(--spread)), var(--color-foreground), #0000 calc(50% + var(--spread))), linear-gradient(var(--color-tertiary), var(--color-tertiary))",
          backgroundPosition: "100% center",
        } as CSSProperties
      }
    >
      {children}
    </span>
  );
}
