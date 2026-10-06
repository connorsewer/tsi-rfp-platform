import { AutoRefresh } from "@/components/extract/auto-refresh";
import { FieldsView } from "@/components/extract/fields-view";
import { JobStatus } from "@/components/extract/job-status";
import { RunExtraction } from "@/components/extract/run-extraction";
import { getDb } from "@/lib/domain/db";
import { fieldsView } from "@/lib/extract/fields-view";
import { isJobLive } from "@/lib/extract/jobs";
import { extractionRefusal, latestExtractionJob } from "@/lib/extract/run";
import { me } from "@/lib/shell/me";
import { confirmExtractedField, startExtraction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Fields · TSI RFX" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/package.md Fields (WO-UI-23). */
export default async function FieldsPage({ params }: PageProps<"/rfps/[rfp_id]/extraction">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  const fields = fieldsView(db, rfp_id);
  const job = latestExtractionJob(db, rfp_id);
  const running = isJobLive(job);
  // D-151: extraction reads the files as soon as they are in; the attestation doesn't gate it.
  const locked = extractionRefusal(db, rfp_id);
  // Audit U3-27: with its fields on the page, "already ran" says nothing the fields don't (Activity has the run).
  const said = locked && !(fields.length > 0 && locked.startsWith("Extraction already ran")) ? locked : null;

  const toolbar = (
    <div className="flex flex-wrap items-center gap-3">
      <JobStatus job={job} what="Extraction" />
      {locked && !running ? (
        said && <span className="text-table text-muted-foreground">{said}</span>
      ) : (
        // A5-26: a viewer can't start extraction, so it isn't offered.
        signed.role !== "viewer" && <RunExtraction rfpId={rfp_id} start={startExtraction} running={running} label={fields.length ? "Run extraction again" : "Run extraction"} />
      )}
    </div>
  );

  return (
    <>
      <AutoRefresh active={running} />
      <FieldsView rfpId={rfp_id} fields={fields} actorId={signed.actorId} confirm={confirmExtractedField} toolbar={toolbar} />
    </>
  );
}
