import { GovernanceChip } from "@/components/tsi/governance-chip";
import { Meter } from "@/components/tsi/meter";
import { TextLink } from "@/components/tsi/text-link";
import { monthDay } from "@/lib/format/date";
import type { OverviewAnalysis } from "@/lib/rfp/overview";
import { cn } from "@/lib/utils";
import { SystemMark } from "./system-mark";

/**
 * D-193 section 4, the analysis, labeled as the system's (C3): the decision package's four
 * dimensions with a level, one reason and the judge's score, then fit, the support tier and win
 * themes. Only the gate chip uses a governance hue; levels, tier and themes stay neutral. A package
 * older than the fields and gates it read says so, with the way to Decision, where a writer refreshes it.
 */
export function Analysis({ analysis, rfpId }: { analysis: OverviewAnalysis; rfpId: string }) {
  const decision = `/rfps/${rfpId}/decision`;
  const foot = analysis.fit.length > 0 || !!analysis.tier || analysis.themes.length > 0;
  return (
    <section aria-labelledby="ov-analysis" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="flex items-center gap-2.5">
          <h2 id="ov-analysis" className="text-table font-semibold">
            The analysis
          </h2>
          <SystemMark />
        </div>
        <p className="text-meta text-muted-foreground">
          {analysis.made_at && <>From the decision package, {monthDay(analysis.made_at)}. </>}
          {analysis.stale && <>Fields or gates changed since. </>}
          <TextLink href={decision} inline>
            Open Decision
          </TextLink>
        </p>
      </div>
      <div className="overflow-hidden rounded-md border border-border bg-surface">
        {analysis.dimensions.length > 0 && (
          <ul className="grid @xl:grid-cols-2 @4xl:grid-cols-4">
            {analysis.dimensions.map((d, i) => (
              <li key={d.key} className={dimClass(i)}>
                <span className="text-meta text-muted-foreground">{d.name}</span>
                {d.level && <span className="text-title-sm font-semibold">{d.level}</span>}
                {d.gate && <GovernanceChip family={d.gate.family} label={d.gate.text} className="w-fit" />}
                {/* With no level, the reason takes the level's place and reads in the foreground, not alone and muted. */}
                {d.reason && <p className={cn("line-clamp-3 text-table text-pretty", d.level && "text-muted-foreground")}>{d.reason}</p>}
                {d.score !== null && <Meter value={d.score} max={5} label={`${d.name} score`} valueText={`Score ${d.score.toFixed(1)} of 5`} barClassName="w-14" className="mt-auto pt-1" />}
              </li>
            ))}
          </ul>
        )}
        {foot && (
          <div className="grid border-border @3xl:grid-cols-3 [&:not(:first-child)]:border-t">
            {analysis.fit.length > 0 && (
              <div className="flex min-w-0 flex-col gap-2 border-border p-4 not-first:border-t @3xl:not-first:border-t-0 @3xl:not-first:border-l">
                <span className="text-meta text-muted-foreground">Fit</span>
                <ul className="flex flex-col gap-2">
                  {analysis.fit.map((f) => (
                    <li key={f.label} className="flex flex-col gap-1">
                      <span className="flex justify-between gap-3 text-table">
                        <span className="min-w-0 truncate">{f.label}</span>
                        <span className="shrink-0 font-semibold tabular-nums">{f.value}</span>
                      </span>
                      {f.share !== null && <Meter value={f.share} label={f.label} barClassName="w-full" className="w-full" />}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {analysis.tier && (
              <div className="flex min-w-0 flex-col gap-1.5 border-border p-4 not-first:border-t @3xl:not-first:border-t-0 @3xl:not-first:border-l">
                <span className="text-meta text-muted-foreground">Support tier</span>
                {analysis.tier.assigned ? (
                  <>
                    <span className="text-title-sm font-semibold">{analysis.tier.assigned}</span>
                    {analysis.tier.by && <span className="text-meta text-muted-foreground">{analysis.tier.by}</span>}
                    {analysis.tier.suggested && (
                      <p className="flex flex-col gap-0.5 text-table text-pretty text-muted-foreground">
                        <SystemMark />
                        <span>
                          {analysis.tier.suggested === analysis.tier.assigned ? "The system also suggested" : "The system suggested"} {analysis.tier.suggested.toLowerCase()}
                          {analysis.tier.why ? `: ${lowerFirst(analysis.tier.why)}` : "."}
                        </span>
                      </p>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col gap-1 rounded-sm border border-dashed border-border-strong px-2.5 py-2">
                    <SystemMark />
                    <span className="text-body">The system suggests {analysis.tier.suggested?.toLowerCase()}</span>
                    {analysis.tier.why && <span className="text-table text-pretty text-muted-foreground">{analysis.tier.why}</span>}
                    <span className="text-meta text-muted-foreground">Not assigned yet</span>
                  </div>
                )}
              </div>
            )}
            {analysis.themes.length > 0 && (
              <div className="flex min-w-0 flex-col gap-1.5 border-border p-4 not-first:border-t @3xl:not-first:border-t-0 @3xl:not-first:border-l">
                <span className="flex items-center gap-2">
                  <span className="text-meta text-muted-foreground">Win themes</span>
                  <SystemMark />
                </span>
                <ul className="flex flex-col gap-1 text-table">
                  {analysis.themes.map((t) => (
                    <li key={t} className="flex gap-2">
                      <span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-full bg-tertiary" />
                      <span className="text-pretty">{t}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** Dividers between the four dimensions: one column on phones, two at @xl, four at @4xl. */
function dimClass(i: number): string {
  return [
    "flex min-w-0 flex-col gap-1.5 border-border p-4",
    i > 0 && "border-t",
    i === 1 && "@xl:border-t-0 @xl:border-l",
    i === 2 && "@4xl:border-t-0",
    i === 3 && "@xl:border-l @4xl:border-t-0",
    i === 2 && "@4xl:border-l",
  ]
    .filter(Boolean)
    .join(" ");
}
