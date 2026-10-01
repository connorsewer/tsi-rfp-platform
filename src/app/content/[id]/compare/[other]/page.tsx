import { notFound } from "next/navigation";
import { CompareView } from "@/components/library/compare-view";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { comparePair, type Comparison } from "@/lib/library/compare";
import { resolvePairAction } from "../../actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const dynamic = "force-dynamic";

export const metadata = { title: "Compare · Library · TSI RFX" };

/** What the cleanup pass said about the pair, in one line. */
function relationWords(c: Comparison): string {
  if (c.retired) return "One of these is already retired, so there is nothing to settle here.";
  switch (c.relation.kind) {
    case "conflict":
      return `The cleanup pass read these as giving different facts for the same question (${Math.round(c.relation.probability * 100)}%).`;
    case "folded":
      return `The cleanup pass folded ${c.relation.into === c.a.id ? "the other entry into this one" : "this entry into the other"}, so drafting uses ${c.relation.into === c.a.id ? "this one" : "the other"}.`;
    case "kept_separate":
      return "Kept apart: someone said these are different answers.";
    case "none":
      return "The cleanup pass hasn't paired these.";
  }
}

/** D-072 (audit L-04). */
export default async function ComparePage({ params }: PageProps<"/content/[id]/compare/[other]">) {
  await showViewerTimes();
  const { id, other } = await params;
  const c = comparePair(getDb(), id, other);
  if (!c) notFound();
  return (
    <PageFrame>
      <PageHeader
        title="Compare two answers"
        meta={
          <>
            {relationWords(c)}
            {c.too_long ? " Too long to mark the differences word by word." : null}
          </>
        }
      />
      <CompareView c={c} resolve={resolvePairAction.bind(null, id, other)} />
    </PageFrame>
  );
}
