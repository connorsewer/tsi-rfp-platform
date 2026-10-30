import { TextLink } from "@/components/tsi/text-link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Meter } from "@/components/tsi/meter";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { Tags } from "lucide-react";
import { LabelPair } from "@/components/evals/label-pair";
import { LabelCase, UndoLastRead } from "@/components/evals/label-case";
import { getDb } from "@/lib/domain/db";
import { lastLabeled, labelProgress, nextPair } from "@/lib/evals/label-store";
import { caseProgress, lastLabeledCase, nextCase } from "@/lib/evals/jev-cases";
import { JUDGED_LINES, lineKey } from "@/lib/evals/policy-lines";
import { labelPairAction, undoLabelAction } from "./actions";
import { labelCaseAction, undoCaseAction } from "../cases/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Label checks · Settings · Signet" };
export const dynamic = "force-dynamic";

const actWords = (key: string) => {
  const act = JUDGED_LINES.find((l) => lineKey(l) === key)?.act;
  return act ? `This read decides whether the app ${act}.` : "";
};

/**
 * D-116. Two samples for the accuracy check, one card each: reads (a sampled answer from Jev) and claim
 * checks (a sentence from a drafted answer and the passage the sentence check reads it against). One
 * item at a time, one key labels it and the next shows. The page never says what the check answered,
 * so each label is the person's own. The keys belong to the first card with something to label.
 * /settings/system/cases redirects here (next.config.ts).
 */
export default async function LabelChecksPage() {
  await showViewerTimes();
  const db = getDb();
  const reads = caseProgress(db);
  const readsDone = reads.total - reads.left;
  const item = nextCase(db);
  const pairs = labelProgress(db);
  const pairsDone = pairs.total - pairs.left;
  const pair = nextPair(db);
  const meter = (value: number, max: number, label: string) => (max > 0 ? <Meter value={value} max={max} label={label} valueText={`${value} of ${max} done`} barClassName="w-24" /> : undefined);
  // Nothing to label in either card: the last one carries the way back to Check accuracy.
  const allDone = !item && !pair;
  // The last read was just labeled: its card keeps an undo (link and U), so the pair card must not take U.
  const readsUndo = !item && !!lastLabeledCase(db);
  const back = <TextLink href="/settings/system#check-accuracy">Open Check accuracy on System</TextLink>;
  return (
    <PageFrame width="reading">
      <PageHeader title="Label checks" />
      <div className="flex flex-col gap-card-gap">
        <Card id="reads-h" title="Reads" meta={meter(readsDone, reads.total, "Reads labeled")} attrs={{ id: "reads" }} className="scroll-mt-4" bodyClassName="px-4">
          {item ? (
            <div className="py-4"><LabelCase key={item.case_id} item={{ id: item.case_id, question: item.question, state: item.state }} line={actWords(item.line)} canUndo={!!lastLabeledCase(db)} label={labelCaseAction} undo={undoCaseAction} /></div>
          ) : (
            <EmptyState icon={Tags} title={reads.total ? "Every read is labeled." : "No reads to label yet."} body={reads.total ? undefined : "They arrive when Signet checks an answer near a policy line. There is nothing to start here."} action={readsUndo ? <UndoLastRead undo={undoCaseAction} /> : reads.total ? undefined : <TextLink href="#claim-checks">Go to Claim checks</TextLink>} />
          )}
        </Card>
        <Card id="claims-h" title="Check accuracy samples" meta={meter(pairsDone, pairs.total, "Pairs labeled")} attrs={{ id: "claim-checks" }} className="scroll-mt-4" bodyClassName="px-4">
          {pair ? (
            <div className="py-4"><LabelPair
              key={pair.pair_id}
              pair={{ id: pair.pair_id, claim: pair.claim, passage: pair.passage, source: pair.source }}
              canUndo={!!lastLabeled(db)}
              keys={!item}
              undoKey={!readsUndo}
              label={labelPairAction}
              undo={undoLabelAction}
            /></div>
          ) : (
            <EmptyState icon={Tags} title={pairs.total ? "Every pair is labeled." : "No pairs to label yet."} action={allDone ? back : undefined} />
          )}
        </Card>
      </div>
    </PageFrame>
  );
}
