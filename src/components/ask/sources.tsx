/**
 * Adapted from AI Elements' Sources (https://github.com/vercel/ai-elements,
 * packages/elements/src/sources.tsx).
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
 * Modified for TSI RFX (see NOTICE in this folder): a plain disclosure button instead of Radix
 * Collapsible; the list opens at once (no height animation) and its rows fade in; each row is the
 * app's source, not a web link: its number, the icon for its kind and its label, and a press opens it
 * the way its citation pill does (`useOpenSource`), never a new tab.
 */
"use client";

import { BookOpen, ChevronRight, FileQuestion, FileText, Layers, Paperclip, PenLine, User, type LucideIcon } from "lucide-react";
import { useId, useState } from "react";
import type { Source } from "@/lib/ask/sources";
import { cn } from "@/lib/utils";
import { opensSomewhere, useOpenSource } from "./answer";

type Shown = Exclude<Source, { kind: "missing" }>;

/** One icon per kind of source (DESIGN.md Iconography), the rail's own where the kind is a place. */
const KIND_ICON: Record<Shown["kind"], LucideIcon> = {
  page: FileText,
  rfp: Layers,
  question: FileQuestion,
  answer: PenLine,
  entry: BookOpen,
  fact: BookOpen,
  file: Paperclip,
  person: User,
};

/**
 * The sources an answer cites and the person may see, in the order of their numbers: what the
 * footer lists. A source the check didn't keep, or one the person can't see, isn't listed or counted.
 */
export function citedSources(numbers: ReadonlyMap<string, number>, cited: ReadonlySet<string>, sources: Record<string, Source>): Array<{ n: number; source: Shown }> {
  return [...numbers]
    .sort((a, b) => a[1] - b[1])
    .flatMap(([id, n]) => {
      const source = cited.has(id) ? sources[id] : undefined;
      return source && source.kind !== "missing" ? [{ n, source }] : [];
    });
}

/**
 * R7 §2: "Used N sources" under a settled answer, folded. Open, each source by its number, the icon
 * for its kind and its label; a press does what its pill does. Pages read are the work line's.
 */
export function Sources({ list }: { list: Array<{ n: number; source: Shown }> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const openSource = useOpenSource();
  if (!list.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="-ml-1 flex items-center gap-1 self-start rounded-xs px-1 text-meta text-tertiary hover:text-foreground focus-visible:focus-ring"
      >
        <ChevronRight aria-hidden className={cn("size-3 transition-transform duration-(--dur-1) ease-out-ui", open && "rotate-90")} />
        {list.length === 1 ? "Used 1 source" : `Used ${list.length} sources`}
      </button>
      {open && (
        <ul id={id} className="flex flex-col">
          {list.map(({ n, source }) => {
            const Icon = KIND_ICON[source.kind];
            const row = (
              <>
                <span className="w-4 shrink-0 text-right tabular-nums text-tertiary">{n}</span>
                <Icon aria-hidden className="size-3.5 shrink-0 text-tertiary" />
                <span className="min-w-0 truncate">{source.label}</span>
                {source.detail && <span className="min-w-0 shrink truncate text-tertiary">{source.detail}</span>}
              </>
            );
            return (
              <li key={n} className="animate-in fade-in-0 duration-(--dur-1) ease-out-ui">
                {opensSomewhere(source) ? (
                  <button type="button" onClick={() => openSource(source)} className="flex w-full items-center gap-2 rounded-xs px-1 py-0.5 text-left text-meta hover:bg-surface-hover focus-visible:focus-ring">
                    {row}
                  </button>
                ) : (
                  <span className="flex items-center gap-2 px-1 py-0.5 text-meta">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
