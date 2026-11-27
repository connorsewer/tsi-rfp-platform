import { Avatar } from "@/components/tsi/avatar";
import { Card } from "@/components/tsi/card";
import { TextLink } from "@/components/tsi/text-link";
import type { OpenLine } from "@/lib/rfp/open-work-lines";
import { groupedLines } from "@/lib/rfp/open-work-lines";
import { cn } from "@/lib/utils";

/**
 * D-481 step 3 (Design canvas, 18 Nov): the Overview's open work, in the drawer's two groups, the same list for
 * everyone. Each line shows who it waits on (a dashed circle while nobody is set), its sentence, when it is usually
 * done, and its press on its own line (Design, 18 Nov). The lead above is the line `lead` names: here it is marked
 * Next up and has no press, so one line never shows two presses on the page.
 */
export function OpenWorkCard({ lines, names, lead }: { lines: readonly OpenLine[]; names: ReadonlyMap<string, string>; lead?: string | null }) {
  if (!lines.length) return null;
  return (
    <Card id="ov-open" title="Open work" meta={<span className="text-meta text-muted-foreground tabular-nums">{lines.length} open</span>} bodyClassName="p-0">
      {groupedLines(lines).map((g) => (
        <section key={g.key} aria-labelledby={`ov-open-${g.key}`} className="border-b border-border px-4 py-3 last:border-b-0">
          <h3 id={`ov-open-${g.key}`} className="mb-1 text-meta font-semibold text-muted-foreground">
            {g.words}
          </h3>
          <ul className="flex flex-col divide-y divide-divider">
            {g.lines.map((l) => (
              <li key={l.key} data-line={l.key} className="flex items-start gap-3 py-2.5">
                {typeof l.person === "string" ? (
                  <Avatar name={names.get(l.person) ?? l.person} id={l.person} size="md" decorative />
                ) : (
                  <span aria-hidden className="inline-block size-[22px] shrink-0 rounded-full border-[1.5px] border-dashed border-border-strong" />
                )}
                <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
                  <span className={cn("text-table text-pretty", l.can ? "text-foreground" : "text-muted-foreground")}>{l.words}</span>
                  {l.when && <span className="text-meta text-muted-foreground">{l.when}</span>}
                  {l.key === lead ? (
                    <span className="text-meta text-muted-foreground">Next up</span>
                  ) : (
                    l.place && (
                      <TextLink href={l.place.href} className="text-table pointer-coarse:min-h-11 inline-flex items-center">
                        {l.place.words}
                      </TextLink>
                    )
                  )}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Card>
  );
}
