import { TextLink } from "@/components/tsi/text-link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Meter } from "@/components/tsi/meter";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { Tags } from "lucide-react";
import { LabelPair } from "@/components/evals/label-pair";
import { getDb } from "@/lib/domain/db";
import { lastLabeled, labelProgress, nextPair } from "@/lib/evals/label-store";
import { labelPairAction, undoLabelAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Label claim checks · Settings · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-116. One pair at a time: a sentence from a drafted answer and the passage the sentence
 * check reads it against. One key labels it and the next one shows. The page never says what the
 * check read, so each label is the person's own.
 */
export default async function LabelPairsPage() {
  await showViewerTimes();
  const db = getDb();
  const progress = labelProgress(db);
  const pair = nextPair(db);
  const done = progress.total - progress.left;
  return (
    <PageFrame width="reading">
      <PageHeader
        title="Label claim checks"
        meta={progress.total > 0 ? <Meter value={done} max={progress.total} label="Pairs labeled" valueText={`${done} of ${progress.total} done`} barClassName="w-24" /> : undefined}
      />
      {pair ? (
        <LabelPair
          key={pair.pair_id}
          pair={{ id: pair.pair_id, claim: pair.claim, passage: pair.passage, source: pair.source }}
          canUndo={!!lastLabeled(db)}
          label={labelPairAction}
          undo={undoLabelAction}
        />
      ) : (
        // Nothing left to label: the card's body says so, with the way back to Check accuracy as its act.
        <Card id="label-h" title="Pairs to label" bodyClassName="px-4">
          <EmptyState icon={Tags} title={progress.total ? "Every pair is labeled." : "Nothing to label yet."} action={<TextLink href="/settings/system#check-accuracy">Open Check accuracy</TextLink>} />
        </Card>
      )}
    </PageFrame>
  );
}
