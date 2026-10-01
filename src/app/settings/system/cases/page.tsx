import Link from "next/link";
import { SettingsNav } from "@/components/shell/settings-nav";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { Meter } from "@/components/tsi/meter";
import { EmptyState } from "@/components/tsi/empty-state";
import { LabelCase } from "@/components/evals/label-case";
import { getDb } from "@/lib/domain/db";
import { caseProgress, lastLabeledCase, nextCase } from "@/lib/evals/jev-cases";
import { JUDGED_LINES, lineKey } from "@/lib/evals/policy-lines";
import { labelCaseAction, undoCaseAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Label reads · Settings · TSI RFX" };
export const dynamic = "force-dynamic";

const actWords = (key: string) => {
  const act = JUDGED_LINES.find((l) => lineKey(l) === key)?.act;
  return act ? `This read decides whether the app ${act}.` : "";
};

/**
 * Jev audit step 4. One sampled read at a time, from the line with the fewest labels. The page
 * never says what Jev answered, so each label is the person's own.
 */
export default async function LabelCasesPage() {
  await showViewerTimes();
  const db = getDb();
  const progress = caseProgress(db);
  const item = nextCase(db);
  const done = progress.total - progress.left;
  return (
    <PageFrame width="split">
      <PageHeader
        title="Settings"
        nav={<SettingsNav />}
        meta={
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link href="/settings/system#check-accuracy" className="rounded-xs text-link underline-offset-2 outline-none hover:underline focus-visible:focus-ring">
              System › Check accuracy
            </Link>
            {progress.total > 0 && <Meter value={done} max={progress.total} label="Reads labelled" valueText={`${done} of ${progress.total} done`} barClassName="w-24" />}
          </span>
        }
      />
      {item ? (
        <LabelCase key={item.case_id} item={{ id: item.case_id, question: item.question, state: item.state }} line={actWords(item.line)} canUndo={!!lastLabeledCase(db)} label={labelCaseAction} undo={undoCaseAction} />
      ) : (
        <EmptyState
          title={progress.total ? "Every read is labelled" : "No reads to label yet"}
          body={progress.total ? "New reads are sampled as the app works. The lines show in System › Check accuracy." : "Reads are sampled as the app uses Jev. Come back once it has read some RFPs or library entries."}
        />
      )}
    </PageFrame>
  );
}
