/**
 * Adapted from AI Elements' Context (https://github.com/vercel/ai-elements,
 * packages/elements/src/context.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): only the ring (`ContextIcon`) is kept, at 14 px,
 * measuring the person's AI spend this week against their own allowance instead of tokens; it stops
 * at full, draws in the line's own neutral colour at every fill (never red or amber), and is hidden
 * from assistive tech because the words beside it carry the figures. No hover card of its own: the
 * spend line's tooltip is the hover.
 */

const RADIUS = 10;
const VIEWBOX = 24;
const CENTER = 12;
const STROKE = 2.5;

/** How much of the ring is filled, 0 to 1: the share of the allowance spent, stopping at full. */
export function ringFill(used: number, allowance: number): number {
  if (!(allowance > 0) || !(used > 0)) return 0;
  return Math.min(1, used / allowance);
}

/** R5, DESIGN.md Ask "Spend ring": beside the spend line only, filling toward the person's allowance. */
export function SpendRing({ used, allowance }: { used: number; allowance: number }) {
  const circumference = 2 * Math.PI * RADIUS;
  const fill = ringFill(used, allowance);
  const offset = circumference * (1 - fill);
  return (
    <svg aria-hidden width="14" height="14" viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`} className="shrink-0">
      <circle cx={CENTER} cy={CENTER} r={RADIUS} fill="none" stroke="currentColor" strokeWidth={STROKE} opacity="0.3" />
      {fill > 0 && (
        <circle
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={STROKE}
          strokeLinecap="round"
          strokeDasharray={`${circumference} ${circumference}`}
          strokeDashoffset={offset}
          style={{ transform: "rotate(-90deg)", transformOrigin: "center" }}
        />
      )}
    </svg>
  );
}
