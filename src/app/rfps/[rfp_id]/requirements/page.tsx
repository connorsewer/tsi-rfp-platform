import { RequirementsView } from "@/components/extract/requirements-view";
import { getDb } from "@/lib/domain/db";
import { requirementsView } from "@/lib/extract/requirements-view";
import { me } from "@/lib/shell/me";
import { addArtifactAction, addRequirementAction, changeKindsAction, editRequirementAction, joinWithNextAction, readLibraryCoverage, recordGateDisposition, recordSuggestedPasses, removeRequirementAction, rereadAction } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Requirements · TSI RFX" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/package.md Requirements (WO-UI-23): the table, the Gates filter and the gate sheet. */
export default async function RequirementsPage({ params }: PageProps<"/rfps/[rfp_id]/requirements">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  return (
    <RequirementsView
      rfpId={rfp_id}
      data={requirementsView(getDb(), rfp_id)}
      actorId={signed.actorId}
      actorName={signed.name}
      record={recordGateDisposition}
      recordPasses={recordSuggestedPasses}
      readCoverage={readLibraryCoverage}
      // AE-2: a viewer sees the list without the edit acts (the acts refuse a viewer anyway).
      edit={signed.role === "viewer" ? undefined : { add: addRequirementAction, save: editRequirementAction, remove: removeRequirementAction, addArtifact: addArtifactAction, kinds: changeKindsAction, join: joinWithNextAction, reread: rereadAction }}
    />
  );
}
