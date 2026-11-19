"use client";

import { Check, X } from "lucide-react";
import Link from "@/components/ui/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ChecklistStep {
  key: string;
  label: string;
  /** Where the step happens. Without one the row isn't a link, and `act` does the step in place. */
  href?: string;
  done: boolean;
  /** What is there now, or what to do: "3,216 entries", "Upload from Word". */
  detail?: string;
  /** D-151: the step's own control (a stage check's Done), shown while the step is open. */
  act?: React.ReactNode;
}

/**
 * The one checklist card on Today: the workspace setup and a person's
 * getting-started acts (D-133) both use it. Each row opens where the step happens; the card
 * records nothing, and goes away once every step is done or the person hides it. D-151: a stage's
 * portal checks use it too, each row with its own Done in place of a link.
 */
export function ChecklistCard({
  title,
  note,
  steps,
  hide,
  bare = false,
}: {
  title: string;
  /** After "N of M done.": how the list behaves. */
  note: string;
  steps: ChecklistStep[];
  /** Offers a close button that runs this; without it the card stays until the steps are done. */
  hide?: () => void;
  /** The card sits in a section card that already carries the title: the heading is for assistive tech only and the card brings no rule or inset. */
  bare?: boolean;
}) {
  const id = useId();
  const [hidden, setHidden] = useState(false);
  const done = steps.filter((s) => s.done).length;
  if (hidden || done === steps.length) return null;
  return (
    <section aria-labelledby={id} className={bare ? undefined : "border-b border-border px-(--gutter) py-4"}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id={id} className={cn("text-table font-semibold", bare && "sr-only")}>
            {title}
          </h2>
          <p className={cn("text-meta text-muted-foreground tabular-nums", !bare && "mt-0.5")}>
            {done} of {steps.length} done. {note}
          </p>
        </div>
        {hide && (
          <Button
            variant="ghost"
            size="icon-sm"
            className="-mt-1 -mr-1.5"
            aria-label={`Hide ${title.toLowerCase()}`}
            onClick={() => {
              setHidden(true);
              hide();
            }}
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
      <ol className="mt-3 flex flex-col">
        {steps.map((s, i) => {
          const row = (
            <>
              <span
                aria-hidden
                className={cn("inline-grid size-4.5 shrink-0 place-items-center rounded-full border text-label-xs tabular-nums", s.done ? "border-foreground bg-foreground text-background" : "border-border-strong text-muted-foreground")}
              >
                {s.done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn("min-w-0 flex-1", s.done && "text-muted-foreground")}>
                {s.label}
                <span className="sr-only">{s.done ? ", done" : ", to do"}</span>
              </span>
              {s.detail && <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{s.detail}</span>}
            </>
          );
          return (
            <li key={s.key} className={cn(!s.href && "@container")}>
              {s.href ? (
                <Link href={s.href} className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring">
                  {row}
                </Link>
              ) : (
                <div className="-mx-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-2 py-1.5 text-table">
                  {row}
                  {!s.done && s.act && <div className="basis-full pl-7 @md:basis-auto @md:pl-0">{s.act}</div>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
