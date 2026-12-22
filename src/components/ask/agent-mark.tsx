"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { usePulse } from "./pulse";
import { useStill } from "./shimmer";

// D-228, D-227. The geometry is SignetMark's (components/brand/signet-mark.tsx); change both together.
const QUARTER = "M11.82 31H27.5A3.5 3.5 0 0 0 31 27.5V11.82A3.5 3.5 0 0 0 26.87 8.37A23 23 0 0 0 8.37 26.87A3.5 3.5 0 0 0 11.82 31Z";

/** In mark units. */
const DRIFT: [number, number][] = [
  [-3, -3],
  [3, -3],
  [3, 3],
  [-3, 3],
];

const EASE = "cubic-bezier(0.2, 0, 0, 1)";

/** `working` is the screen's one pulse (`data-pulse`); under reduced motion or forced colours it holds still. */
export function AgentMark({ className, working = false, mono = false, greet = false }: { className?: string; working?: boolean; mono?: boolean; greet?: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const still = useStill();
  const moving = working && !still;

  useEffect(() => {
    const svg = ref.current;
    if (!moving || !svg) return;
    const pieces = Array.from(svg.querySelectorAll<SVGGElement>("[data-piece]"));
    if (pieces.some((p) => typeof p.animate !== "function")) return;
    const breaths = pieces.map((p, i) => {
      const [x, y] = DRIFT[i];
      return p.animate(
        [
          { transform: "translate(0, 0)", easing: EASE },
          { transform: `translate(${x}px, ${y}px)`, easing: EASE, offset: 0.35 },
          { transform: "translate(0, 0)", offset: 0.7 },
          { transform: "translate(0, 0)" },
        ],
        { duration: 1800, delay: i * 150, iterations: Infinity },
      );
    });
    return () => breaths.forEach((b) => b.cancel());
  }, [moving]);
  usePulse(ref, moving);

  const ink = mono ? "fill-current" : "fill-ink";
  return (
    <svg
      ref={ref}
      viewBox="8 8 48 48"
      aria-hidden
      data-agent-mark={greet ? "greet" : ""}
      data-pulse={moving ? "" : undefined}
      className={cn("shrink-0 overflow-visible", className)}
    >
      <g data-piece className="[transform-box:fill-box] [transform-origin:center]">
        <path d={QUARTER} className={ink} />
      </g>
      <g data-piece className="[transform-box:fill-box] [transform-origin:center]">
        <rect x="33" y="8" width="23" height="23" rx="3.5" className={mono ? "fill-current" : "fill-blue-600"} />
      </g>
      <g data-piece className="[transform-box:fill-box] [transform-origin:center]">
        <path d={QUARTER} transform="rotate(180 32 32)" className={ink} />
      </g>
      <g data-piece className="[transform-box:fill-box] [transform-origin:center]">
        <rect x="8" y="33" width="23" height="23" rx="3.5" className={ink} />
      </g>
    </svg>
  );
}

/** [x, y, turn]. */
const FROM: [number, number, number][] = [
  [-14, -10, -90],
  [14, -14, 90],
  [12, 14, -90],
  [-12, 12, 90],
];

/** Only when a click opens Ask: keyboard-opened surfaces don't animate (DESIGN.md). */
export function greetMark(root: ParentNode | null | undefined) {
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  root.querySelectorAll<SVGSVGElement>('[data-agent-mark="greet"]').forEach((svg) => {
    svg.querySelectorAll<SVGGElement>("[data-piece]").forEach((p, i) => {
      const [x, y, r] = FROM[i];
      p.animate?.([{ opacity: 0, transform: `translate(${x}px, ${y}px) rotate(${r}deg)` }, { opacity: 1, transform: "none" }], {
        duration: 400,
        delay: i * 60,
        easing: EASE,
        fill: "backwards",
      });
    });
  });
}
