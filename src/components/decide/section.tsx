import { Card } from "@/components/tsi/card";
import { cn } from "@/lib/utils";
import type { FactorLine } from "@/lib/decide/decision-view";
import { TextLink } from "@/components/tsi/text-link";

/**
 * One numbered section of a read-and-act stage page (Decision, Checklist, Export, Debrief, Final QA,
 * Proposal): a card (D-206) whose header band carries the number, the title and an aside. Focusable,
 * so J and K can land on it; `ev` is what E opens in the evidence panel. A lone section goes
 * unnumbered (`n` left out): "1" with nothing after it counts nothing. A view with one section has no
 * heading either: leave `title` out and give `label`, the name the section carries for assistive tech;
 * the card then has no band. `meta` sits at the band's end; a section with nothing more to say leaves
 * `children` out and is its band alone.
 */
export function Section({ n, id, title, label, aside, meta, ev, children }: { n?: number; id: string; title?: React.ReactNode; label?: string; aside?: React.ReactNode; meta?: React.ReactNode; ev?: string; children?: React.ReactNode }) {
  const body = (title === undefined && aside) || (children != null && children !== false);
  return (
    <Card
      id={`${id}-h`}
      title={
        title !== undefined ? (
          <span className="flex items-baseline gap-2">
            {n !== undefined && (
              <span aria-hidden className="font-normal text-tertiary tabular-nums group-focus/section:text-activity">
                {n}
              </span>
            )}
            {title}
          </span>
        ) : undefined
      }
      lead={title !== undefined ? aside : undefined}
      meta={meta}
      attrs={{ id, tabIndex: -1, "data-section": "", "data-ev": ev, "aria-label": title === undefined ? label : undefined }}
      className="group/section scroll-mt-4 outline-none transition-colors duration-(--dur-1) ease-out-ui focus:border-focus"
      bodyClassName="flex min-w-0 flex-col gap-2.5 p-4"
    >
      {body ? (
        <>
          {/* With no band, the aside leads the body. */}
          {title === undefined && aside && <div className="flex flex-wrap items-center gap-2">{aside}</div>}
          {children}
        </>
      ) : undefined}
    </Card>
  );
}

/** "Factor: …", "Concern: …": the word leads, the text follows, the locators open the panel. */
export function Lines({ lines, empty, max = 8 }: { lines: FactorLine[]; empty: string; max?: number }) {
  if (lines.length === 0) return <p className="text-table text-pretty text-muted-foreground">{empty}</p>;
  return (
    <ul className="flex flex-col gap-1.5 text-table">
      {lines.slice(0, max).map((l, i) => (
        <li key={i} className="text-pretty">
          {l.kind && <span className="text-muted-foreground">{l.kind}: </span>}{l.text}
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
