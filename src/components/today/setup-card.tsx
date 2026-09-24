import { Check } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export interface SetupStep {
  key: string;
  label: string;
  /** What is there now, or what to do: "3,216 entries", "Upload from Word". */
  detail: string;
  done: boolean;
  href: string;
}

/**
 * Flow review FX-05: a new workspace's first three steps, on Today until all three are done.
 * Each row opens the page where that step happens; nothing here records anything.
 */
export function SetupCard({ steps }: { steps: SetupStep[] }) {
  const left = steps.filter((s) => !s.done).length;
  if (left === 0) return null;
  return (
    <section aria-label="Set up the workspace" className="border-b border-border px-4 py-4">
      <h2 className="text-table font-semibold">Set up the workspace</h2>
      <p className="mt-0.5 text-meta text-muted-foreground">
        {left} of {steps.length} left. This goes away once all {steps.length} are done.
      </p>
      <ol className="mt-3 flex flex-col">
        {steps.map((s, i) => (
          <li key={s.key}>
            <Link
              href={s.href}
              className="-mx-2 flex items-center gap-2.5 rounded-sm px-2 py-1.5 text-table outline-none hover:bg-surface-hover focus-visible:focus-ring"
            >
              <span
                aria-hidden
                className={cn("inline-grid size-4.5 shrink-0 place-items-center rounded-full border text-[10px] tabular-nums", s.done ? "border-foreground bg-foreground text-background" : "border-border-strong text-muted-foreground")}
              >
                {s.done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
              </span>
              <span className={cn("min-w-0 flex-1", s.done && "text-muted-foreground")}>
                {s.label}
                <span className="sr-only">{s.done ? ", done" : ", to do"}</span>
              </span>
              <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{s.detail}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
