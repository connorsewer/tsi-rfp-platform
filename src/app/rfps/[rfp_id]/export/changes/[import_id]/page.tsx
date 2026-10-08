import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangesReview } from "@/components/export/changes-review";
import { formatDateTime } from "@/components/rfp/dates";
import { SectionHeading } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { changesView } from "@/lib/export/changes-view";
import { decideRfpChange, placeChangeAction, placeFactAction } from "../../../drafting/actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Changes from Word · TSI RFX" };
export const dynamic = "force-dynamic";

/** The changes an edited working copy proposes for this RFP's answers, each accepted or rejected on its own. */
export default async function RfpChangesPage({ params }: PageProps<"/rfps/[rfp_id]/export/changes/[import_id]">) {
  await showViewerTimes();
  const { rfp_id, import_id } = await params;
  const view = changesView(getDb(), import_id);
  if (!view || view.import.rfp_id !== rfp_id) notFound();
  return (
    <div className="flex max-w-[76ch] flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        {/* The RFP header owns the page's h1 (audit IX-33); this is the stage's section title. */}
        <SectionHeading title={<>Changes from {view.import.file_name}</>} />
        <p className="text-table text-muted-foreground">
          Uploaded by {view.import.uploaded_by_name} {formatDateTime(view.import.uploaded_at)} · {view.import.summary.found} {view.import.summary.found === 1 ? "answer" : "answers"} in the file, {view.import.summary.unchanged} unchanged ·{" "}
          <Link href={`/rfps/${rfp_id}/export#s-word`} className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link outline-none focus-visible:focus-ring rounded-xs">
            Back to Export
          </Link>
        </p>
      </div>
      <ChangesReview rows={view.rows} decide={decideRfpChange.bind(null, rfp_id)} place={placeChangeAction.bind(null, rfp_id)} placeFact={placeFactAction.bind(null, rfp_id)} />
    </div>
  );
}
