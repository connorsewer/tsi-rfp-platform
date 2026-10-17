import { TextLink } from "@/components/tsi/text-link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Meter } from "@/components/tsi/meter";
import { Card } from "@/components/tsi/card";
import { EmptyState } from "@/components/tsi/empty-state";
import { Tags } from "lucide-react";
import { LabelCase } from "@/components/evals/label-case";
import { getDb } from "@/lib/domain/db";
import { caseProgress, lastLabeledCase, nextCase } from "@/lib/evals/jev-cases";
import { JUDGED_LINES, lineKey } from "@/lib/evals/policy-lines";
import { labelCaseAction, undoCaseAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Label reads · Settings · Signet" };
export const dynamic = "force-dynamic";

const actWords = (key: string) => {
  const act = JUDGED_LINES.find((l) => lineKey(l) === key)?.act;
  return act ? `This read decides whether the app ${act}.` : "";
};

/**
 * One sampled read at a time, from the line with the fewest labels. The page
 * never says what Jev answered, so each label is the person's own.
 */
export default async function LabelCasesPage() {
  await showViewerTimes();
  const db = getDb();
  const progress = caseProgress(db);
  const item = nextCase(db);
  const done = progress.total - progress.left;
  return (
    <PageFrame width="reading">
      <PageHeader
        title="Label reads"
        meta={progress.total > 0 ? <Meter value={done} max={progress.total} label="Reads labeled" valueText={`${done} of ${progress.total} done`} barClassName="w-24" /> : undefined}
      />
      {item ? (
        <LabelCase key={item.case_id} item={{ id: item.case_id, question: item.question, state: item.state }} line={actWords(item.line)} canUndo={!!lastLabeledCase(db)} label={labelCaseAction} undo={undoCaseAction} />
      ) : (
        // Nothing left to label: the card's body says so, with the way back to Check accuracy as its act.
        <Card id="label-h" title="Reads to label" bodyClassName="px-4">
          <EmptyState icon={Tags} title={progress.total ? "Every read is labeled." : "Nothing to label yet."} action={<TextLink href="/settings/system#check-accuracy">Open Check accuracy</TextLink>} />
        </Card>
      )}
    </PageFrame>
  );
}
