import { TextLink } from "@/components/tsi/text-link";
import { FileDiff } from "lucide-react";
import { notFound } from "next/navigation";
import { ChangesReview, RecordsAsProvider } from "@/components/export/changes-review";
import { me as signedIn } from "@/lib/shell/me";
import { EmptyState } from "@/components/tsi/empty-state";
import { pendingFor } from "@/lib/changes/proposed";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { changeRows } from "@/lib/export/changes-view";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { eq } from "drizzle-orm";
import { acceptApproveRfpChange, decideRfpChange, placeChangeAction, placeFactAction, redoRfpChange } from "../actions";

export const metadata = { title: "Proposed changes · Signet" };
export const dynamic = "force-dynamic";

/** D-178. Every change still waiting on this RFP's answers: from the drafting notes, the consistency pass or a Word copy. */
export default async function ProposedChangesPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/changes">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) notFound();
  const rows = changeRows(db, pendingFor(db, rfp_id));
  return (
    <div className="flex max-w-[76ch] flex-col gap-3">
      {/* Rule 15: no body heading that differs from the breadcrumb ("Answers"); the page hint says what this is. */}
      {/* Rule 14: empty is one sentence and one act at the content's start; Back to Draft is that act. */}
      {rows.length === 0 ? (
        <EmptyState icon={FileDiff} title="No proposed changes are waiting on this RFP's answers." action={<TextLink href={`/rfps/${rfp_id}/drafting`}>Back to Draft</TextLink>} />
      ) : (
        <>
          <TextLink href={`/rfps/${rfp_id}/drafting`} className="w-fit text-table">
            Back to Draft
          </TextLink>
          <RecordsAsProvider name={(await signedIn()).name}>
            <ChangesReview rows={rows} decide={decideRfpChange.bind(null, rfp_id)} acceptApprove={acceptApproveRfpChange.bind(null, rfp_id)} redo={redoRfpChange.bind(null, rfp_id)} place={placeChangeAction.bind(null, rfp_id)} placeFact={placeFactAction.bind(null, rfp_id)} resolves />
          </RecordsAsProvider>
        </>
      )}
    </div>
  );
}
