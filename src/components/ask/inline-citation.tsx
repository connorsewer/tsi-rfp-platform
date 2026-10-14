/**
 * Adapted from AI Elements' Inline Citation (https://github.com/vercel/ai-elements,
 * packages/elements/src/inline-citation.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): only the card's body, shown by the app's own
 * citation pill (B4: the pill keeps its look, so no badge and no hostname). No Embla carousel: the
 * card steps through the sources one claim cites with two icon buttons and an "n of m" index, never
 * wrapping, and a button that would step past an end is hidden in place (audit IX-05). Each source
 * is the app's, by the icon for its kind, its label and detail, and the quote already in the turn's
 * sources; nothing is read to draw it. The app's type scale, tokens and focus ring.
 */
"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef, useState, type ReactNode, type Ref } from "react";
import type { Source } from "@/lib/ask/sources";
import { cn } from "@/lib/utils";
import { KIND_ICON } from "./source-icons";

type Shown = Exclude<Source, { kind: "missing" }>;

/**
 * What one pill's card shows: the sources its claim cites, starting at the pill's own. A group of
 * one has no index. The card is drawn only while open, so it opens at the pill's source each time.
 */
export function CitationCard({ sources, start }: { sources: readonly Shown[]; start: number }) {
  const [at, setAt] = useState(Math.min(Math.max(start, 0), sources.length - 1));
  const prev = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const go = (to: number) => {
    setAt(to);
    // The step just pressed hides at an end, so focus moves to the other one rather than out of the card.
    if (to === 0) next.current?.focus();
    else if (to === sources.length - 1) prev.current?.focus();
  };
  const source = sources[at];
  if (!source) return null;
  const Icon = KIND_ICON[source.kind];
  const many = sources.length > 1;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {many && (
        <div className="-mt-1 -mr-1 flex items-center justify-between gap-2 text-meta text-tertiary">
          <span className="tabular-nums">
            {at + 1} of {sources.length}
          </span>
          <span className="flex items-center gap-0.5">
            <Step ref={prev} label="Previous source" hidden={at === 0} onPress={() => go(at - 1)}>
              <ChevronLeft aria-hidden className="size-3.5" />
            </Step>
            <Step ref={next} label="Next source" hidden={at === sources.length - 1} onPress={() => go(at + 1)}>
              <ChevronRight aria-hidden className="size-3.5" />
            </Step>
          </span>
        </div>
      )}
      <div className="flex min-w-0 items-start gap-1.5">
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-tertiary" />
        <div className="flex min-w-0 flex-col">
          <span className="font-semibold text-pretty break-words">{source.label}</span>
          {source.detail && <span className="text-meta text-pretty break-words text-muted-foreground">{source.detail}</span>}
        </div>
      </div>
      {source.quote && <blockquote className="border-l-2 border-border pl-2.5 text-pretty break-words text-muted-foreground">&ldquo;{source.quote}&rdquo;</blockquote>}
    </div>
  );
}

/** A step through the claim's sources. Past an end it keeps its place but is gone: hidden, out of the tab order. */
function Step({ ref, label, hidden, onPress, children }: { ref: Ref<HTMLButtonElement>; label: string; hidden: boolean; onPress: () => void; children: ReactNode }) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      onClick={onPress}
      className={cn("inline-grid size-6 place-items-center rounded-xs hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring", hidden && "invisible")}
    >
      {children}
    </button>
  );
}
