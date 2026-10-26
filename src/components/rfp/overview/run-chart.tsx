import type { RunChart } from "@/lib/rfp/overview";
import { Card } from "@/components/tsi/card";
import { Section } from "@/components/tsi/section";
import { RunPlot } from "./run-plot";

/**
 * D-193 section 3, the run: the one time chart in the app. The sentence leads; under it a small
 * burnup: answers drafted and approved, each named with its count at the line's end, the plan's
 * pace dashed to its own date, the due date in the attention family (an ink outline, a filled ink
 * chip once late), today in `activity`, and the plan's milestones as marks on the axis. The stage
 * bar draws the stages, so the chart doesn't. Neutral marks only: no verdict hue.
 * The drawing is hidden from assistive tech and the sentence says what it shows.
 */
/** True while the chart has nothing to draw: the sentence alone says where it stands (Change 9). */
export const runHeld = (run: RunChart) => !(run.total > 0 && (run.drafted.length > 1 || run.approved.length > 1));

/** The chart's one sentence, also its accessible text. */
export function RunSentence({ run }: { run: RunChart }) {
  return (
    <p className="text-body text-pretty">
      <span className="font-semibold">{run.lead}</span>
      {run.sentence.length > run.lead.length && <span className="text-muted-foreground"> {run.sentence.slice(run.lead.length).trim()}</span>}
    </p>
  );
}

export function RunChartView({ run, closed, planHref }: { run: RunChart; closed: boolean; planHref: string }) {
  // Change 9: a chart needs two points. Before a drafted or approved line has them, only the sentence says where it stands.
  const title = closed ? "How it ran" : "How far along";
  if (runHeld(run))
    return (
      // One line is never wrapped in a card (rule 4): held, the run is a bare section, named as the counts' section is, since it stands in for it.
      <Section id="ov-run" title={closed ? "Where it ended" : "Where it stands"}>
        <RunSentence run={run} />
      </Section>
    );
  return (
    <Card id="ov-run" title={title} bodyClassName="flex flex-col gap-3 p-4 @xl:p-5">
      <RunSentence run={run} />
      <RunPlot run={run} planHref={planHref} />
    </Card>
  );
}
