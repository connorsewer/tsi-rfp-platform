import type { FactorLine } from "@/lib/decide/decision-view";
import { cn } from "@/lib/utils";
import { TextLink } from "@/components/tsi/text-link";

/**
 * One numbered section of the Decision column (decide.md Layout). Focusable, so J and
 * K can land on it; `ev` is what E opens in the evidence panel. A lone section goes
 * unnumbered (`n` left out): "1" with nothing after it counts nothing (audit U3-26), and
 * it then leaves the number column and starts at the content's edge (rule 15, change 16).
 * A view with one section has no heading either: leave `title` out and give `label`, the
 * name the section carries for assistive tech.
 */
export function Section({ n, id, title, label, aside, ev, children }: { n?: number; id: string; title?: React.ReactNode; label?: string; aside?: React.ReactNode; ev?: string; children: React.ReactNode }) {
  const numbered = n !== undefined;
  const head =
    title !== undefined || aside ? (
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {title !== undefined && (
          <h2 id={`${id}-h`} className="text-title-sm font-semibold">
            {title}
          </h2>
        )}
        {aside}
      </div>
    ) : null;
  return (
    <section
      id={id}
      data-section
      data-ev={ev}
      tabIndex={-1}
      aria-labelledby={title !== undefined ? `${id}-h` : undefined}
      aria-label={title === undefined ? label : undefined}
      className={cn(
        "group/section grid scroll-mt-4 border-t border-border py-5 outline-none transition-shadow duration-(--dur-1) ease-out-ui first:border-t-0 focus:shadow-[inset_2px_0_0_var(--activity)]",
        numbered ? "grid-cols-[1.75rem_minmax(0,1fr)]" : "grid-cols-[minmax(0,1fr)]",
      )}
    >
      {numbered && (
        <span aria-hidden className="pt-0.5 pl-1.5 text-meta text-tertiary tabular-nums group-focus/section:text-activity">
          {n}
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-2.5">
        {head}
        {children}
      </div>
    </section>
  );
}

/** "Factor: …", "Concern: …": the word leads, the text follows, the locators open the panel. */
export function Lines({ lines, empty, max = 8 }: { lines: FactorLine[]; empty: string; max?: number }) {
  if (lines.length === 0) return <p className="text-table text-pretty text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-1.5 text-table">
      {lines.slice(0, max).map((l, i) => (
        <li key={i} className="text-pretty">
          <span className="text-muted-foreground">{l.kind}:</span> {l.text}
          {l.cites.map((c) => (
            <TextLink
              inline
              key={c.ev}
              href={`?ev=${encodeURIComponent(c.ev)}`}
              scroll={false}
              className="ml-1.5 text-meta"
            >
              {c.label}
            </TextLink>
          ))}
        </li>
      ))}
      {lines.length > max && <li className="text-meta text-muted-foreground">{lines.length - max} more in the package run.</li>}
    </ul>
  );
}

export function Plain({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-table text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4 text-table marker:text-tertiary">
      {items.map((t, i) => (
        <li key={i} className="text-pretty">
          {t}
        </li>
      ))}
    </ul>
  );
}

export function Quiet({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={cn("text-table text-pretty text-muted-foreground", className)}>{children}</p>;
}
