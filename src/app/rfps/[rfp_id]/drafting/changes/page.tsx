import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangesReview } from "@/components/export/changes-review";
import { SectionHeading } from "@/components/tsi/page-header";
import { pendingFor } from "@/lib/changes/proposed";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { changeRows } from "@/lib/export/changes-view";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { eq } from "drizzle-orm";
import { decideRfpChange, placeChangeAction, placeFactAction } from "../actions";

export const metadata = { title: "Proposed changes · TSI RFX" };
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
      <div className="flex flex-col gap-0.5">
        <SectionHeading title="Proposed changes" />
        <p className="text-table text-muted-foreground">
          Read each one, edit it if you like, then accept or reject it. Nothing changes until you accept.{" "}
          <Link href={`/rfps/${rfp_id}/drafting`} className="rounded-xs text-link underline decoration-link/40 underline-offset-2 outline-none hover:decoration-link focus-visible:focus-ring">
            Back to Draft
          </Link>
        </p>
      </div>
      <ChangesReview rows={rows} decide={decideRfpChange.bind(null, rfp_id)} place={placeChangeAction.bind(null, rfp_id)} placeFact={placeFactAction.bind(null, rfp_id)} />
    </div>
  );
}
