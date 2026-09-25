"use client";

import { Check, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { hideChecklistAction } from "@/app/onboarding-actions";
import type { ChecklistItem } from "@/lib/tour/checklist";
import { cn } from "@/lib/utils";

/**
 * D-133. A person's first few acts, on Today until they're done or hidden. Each row opens where
 * the act happens and ticks itself once the person has done it; the list records nothing.
 */
export function GettingStartedCard({ items }: { items: ChecklistItem[] }) {
  const [hidden, setHidden] = useState(false);
  const left = items.filter((i) => !i.done).length;
  if (hidden || left === 0) return null;
  return (
    <section aria-labelledby="getting-started" className="border-b border-border px-4 py-4">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="getting-started" className="text-table font-semibold">
            Getting started
          </h2>
          <p className="mt-0.5 text-meta text-muted-foreground tabular-nums">
            {items.length - left} of {items.length} done. Each one ticks itself when you do it.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setHidden(true);
            void hideChecklistAction();
          }}
          aria-label="Hide getting started"
          className="-mt-1 -mr-1.5 inline-grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-surface-hover hover:text-foreground focus-visible:focus-ring"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      </div>
      <ol className="mt-3 flex flex-col">
        {items.map((s, i) => (
          <li key={s.key}>
            <Link href={s.href} className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring">
              <span
                aria-hidden
                className={cn("inline-grid size-4.5 shrink-0 place-items-center rounded-full border text-[10px] tabular-nums", s.done ? "border-foreground bg-foreground text-background" : "border-border-strong text-muted-foreground")}
              >
                {s.done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn("min-w-0 flex-1", s.done && "text-muted-foreground line-through decoration-border-strong")}>
                {s.label}
                <span className="sr-only">{s.done ? ", done" : ", to do"}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
