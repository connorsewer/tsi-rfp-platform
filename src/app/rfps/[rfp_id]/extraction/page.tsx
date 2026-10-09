import { AutoRefresh } from "@/components/extract/auto-refresh";
import { FieldsView } from "@/components/extract/fields-view";
import { Spinner } from "@/components/ui/spinner";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { getDb } from "@/lib/domain/db";
import { fieldsView } from "@/lib/extract/fields-view";
import { me } from "@/lib/shell/me";
import { confirmExtractedField } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { FormError } from "@/components/tsi/form-error";

export const metadata = { title: "Fields · TSI RFX" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/package.md Fields (WO-UI-23). */
export default async function FieldsPage({ params }: PageProps<"/rfps/[rfp_id]/extraction">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  const fields = fieldsView(db, rfp_id);
  // A5-08: the read's status is the stage bar line's, so the two can't disagree. A5-05: the fields
  // are read with the files, and read again with "Read the RFP again"; no button of its own here.
  const read = packageRead(chainStatus(db, rfp_id, signed.actorId, new Date(), []));
  const running = read?.status === "running";

  const toolbar =
    read &&
    (running ? (
      <span role="status" className="inline-flex items-center gap-1.5 text-table text-activity">
        <Spinner className="size-3.5" />
        {read.message}
      </span>
    ) : (
      <FormError inline role="status" className="text-table">{`${read.name} stopped: ${read.message}`}</FormError>
    ));

  return (
    <>
      <AutoRefresh active={running} />
      <FieldsView rfpId={rfp_id} fields={fields} actorId={signed.actorId} confirm={confirmExtractedField} toolbar={toolbar} />
    </>
  );
}
