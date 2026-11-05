import { AutoRefresh } from "@/components/extract/auto-refresh";
import { FieldsView } from "@/components/extract/fields-view";
import { Spinner } from "@/components/ui/spinner";
import { chainStatus } from "@/lib/chain/status";
import { packageRead } from "@/lib/chain/status-words";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { fieldsView } from "@/lib/extract/fields-view";
import { me } from "@/lib/shell/me";
import { confirmExtractedField, markFieldNotStated, saveSummaryChoice } from "./actions";
import { proposalSettings, summaryOf, summaryRead, summarySaidBy } from "@/lib/export/proposal/build";
import { actorName } from "@/lib/shell/people";
import { peopleNames } from "@/lib/people/roster";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { FormError } from "@/components/tsi/form-error";

export const metadata = { title: "Fields · Signet" };
export const dynamic = "force-dynamic";

export default async function FieldsPage({ params }: PageProps<"/rfps/[rfp_id]/extraction">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const db = getDb();
  const fields = fieldsView(db, rfp_id);
  const rfpZone = db.select({ zone: rfp_opportunities.submission_timezone }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()?.zone ?? null;
  // The read's status is the stage bar line's, so the two can't disagree. The fields
  // are read with the files, and read again with "Read the RFP again"; no button of its own here.
  const read = packageRead(chainStatus(db, rfp_id, signed.actorId, new Date(), []));
  const running = read?.status === "running";
  // D-265: the proposal's executive summary choice, shown here so its page limit is seen at triage.
  const limit = summaryRead(db, rfp_id);
  const said = summarySaidBy(db, rfp_id);
  const summary = { ...summaryOf(proposalSettings(db, rfp_id).settings, limit), said: said ? { by: actorName(said.actor_id, peopleNames(db)), at: said.at } : null, read: limit };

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
      <FieldsView rfpId={rfp_id} rfpZone={rfpZone} fields={fields} actorId={signed.actorId} confirm={confirmExtractedField} notStated={markFieldNotStated} toolbar={toolbar} summary={summary} saveSummary={saveSummaryChoice} />
    </>
  );
}
