import { TextLink } from "@/components/tsi/text-link";
import Link from "next/link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Meter } from "@/components/tsi/meter";
import { EmptyState } from "@/components/tsi/empty-state";
import { LabelPair } from "@/components/evals/label-pair";
import { getDb } from "@/lib/domain/db";
import { lastLabeled, labelProgress, nextPair } from "@/lib/evals/label-store";
import { labelPairAction, undoLabelAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Label claim checks · Settings · TSI RFX" };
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
    <PageFrame width="split">
      <PageHeader
        title="Label claim checks"
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link href="/settings/system#check-accuracy" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              System › Check accuracy
            </Link>
            {progress.total > 0 && <Meter value={done} max={progress.total} label="Pairs labeled" valueText={`${done} of ${progress.total} done`} barClassName="w-24" />}
          </span>
        }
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
        <EmptyState
          variant="panel"
          title={progress.total ? "Every pair is labeled. Measure the check or sample more pairs." : "No pairs to label yet. Sample them from the drafts."}
          action={<TextLink href="/settings/system#check-accuracy">Open Check accuracy</TextLink>}
        />
      )}
    </PageFrame>
  );
}
