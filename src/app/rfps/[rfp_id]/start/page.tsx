import { notFound } from "next/navigation";
import Link from "@/components/ui/link";
import { AddFilesDialog } from "@/components/package/add-files-dialog";
import { PutBackButton } from "@/components/rfp/start/put-back-button";
import { StartView } from "@/components/rfp/start/start-view";
import { GatesCard } from "@/components/rfp/start/gates-card";
import { UnsureGroups } from "@/components/rfp/start/unsure-groups";
import { buttonVariants } from "@/components/ui/button";
import { getDb } from "@/lib/domain/db";
import { putBackPreview } from "@/lib/draft/take-back";
import { startGates } from "@/lib/extract/gate-suggested";
import { count } from "@/lib/format/count";
import { weekdayMonthDay } from "@/lib/format/date";
import { rfpFrameForPage } from "@/lib/rfp/frame";
import { leadWithMove, startPage } from "@/lib/rfp/start";
import { chainStatus } from "@/lib/chain/status";
import { locate } from "@/lib/rfp/stages";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { buyerQaCounts } from "@/lib/rfp/buyer-questions";
import { startUnsure } from "@/lib/rfp/start-unsure";
import { startCount } from "@/lib/rfp/tab-counts";
import { CLOSED_STATES } from "@/lib/rfp/lifecycle";
import { me, myRfpActs, myViewer } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { cn } from "@/lib/utils";
import { putBackFirstDrafts } from "../drafting/actions";
import { addFiles, removeAddedFilesAction, replacesFileAction, undoRemoveFilesAction } from "../package/actions";
import { changeKindsEachAction, recordSuggestedGatesAction, rereadAction, unmarkKindsAction, unrecordSuggestedGatesAction } from "../requirements/actions";

export const metadata = { title: "Start · Signet" };
export const dynamic = "force-dynamic";

/** The view an RFP link opens, by the stages shown ("Checklist"), or null for a page apart or another RFP's. */
function placeLabel(rfp_id: string, href: string): string | null {
  const root = `/rfps/${rfp_id}/`;
  if (!href.startsWith(root)) return null;
  const [path, search = ""] = href.slice(root.length).split("#")[0].split("?");
  return locate(path.split("/"), search, teamFeaturesOn()).sub?.label ?? null;
}

/** D-531: Signet Lite's Start tab. A page like any other: it does not read the lens; Lite's tab and landing point here. */
export default async function StartRoute({ params }: PageProps<"/rfps/[rfp_id]/start">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const frame = rfpFrameForPage(db, rfp_id);
  if (!frame) notFound();
  const signed = await me();
  const canEdit = await seesRfpEdits(db, rfp_id);
  const own = startPage(db, frame);
  const move = CLOSED_STATES.has(frame.rfp.lifecycle_state) ? null : chainStatus(db, rfp_id, await myViewer(), new Date(), await myRfpActs(rfp_id)).waiting;
  const page = { ...own, lead: leadWithMove(own.lead, move && { ...move, where: placeLabel(rfp_id, move.href) }) };
  const { lead } = page;
  // Taken back: Put back is the primary, with its count, as Draft's More menu has it; a reader gets the draft instead.
  const back = lead.state === "taken_back" && canEdit ? putBackPreview(db, rfp_id) : null;
  const primary =
    lead.primary && "act" in lead.primary ? (
      back?.ok ? (
        <PutBackButton rfpId={rfp_id} label={`Put back ${count(back.drafts + back.guesses, "first-draft change")}`} run={putBackFirstDrafts} />
      ) : null
    ) : lead.primary ? (
      <Link href={lead.primary.href} className={cn(buttonVariants(), "min-h-11")}>
        {lead.primary.label}
      </Link>
    ) : null;
  const earlier = page.files.map((f) => ({ id: f.id, name: f.name, background: f.background }));
  const addFilesButton = canEdit ? (
    <AddFilesDialog rfpId={rfp_id} actorId={signed.actorId} submit={addFiles} hasRequirements={frame.counts.requirements > 0} reread={rereadAction} earlier={earlier} replace={replacesFileAction} undo={{ remove: removeAddedFilesAction, again: undoRemoveFilesAction }} />
  ) : null;
  // Upload-to-draft P2: the unsure rows by Signet's guess. Read only while there are any, so a settled RFP pays nothing.
  // P2b: the one number Start lists for a person, the same the Start tab and Today show.
  const needs = startCount(db, rfp_id, { unsure: page.unsure });
  const unsure = needs.unsure > 0 ? <UnsureGroups rfpId={rfp_id} unsure={startUnsure(db, rfp_id)} mark={canEdit ? changeKindsEachAction : undefined} unmark={canEdit ? unmarkKindsAction : undefined} /> : null;
  // P2b-2: the gates card, while a gate is open or the last press of Signet's suggestions can still be undone (two small reads).
  const g = startGates(db, rfp_id);
  const gates =
    needs.gates > 0 || (g.last && !CLOSED_STATES.has(frame.rfp.lifecycle_state)) ? (
      <GatesCard rfpId={rfp_id} gates={g} lastWhen={g.last ? weekdayMonthDay(g.last.at) : null} record={canEdit ? recordSuggestedGatesAction : undefined} unrecord={canEdit ? unrecordSuggestedGatesAction : undefined} />
    ) : null;
  return <StartView page={page} primary={primary} addFiles={addFilesButton} unsure={unsure} needs={needs} gates={gates} buyerAnswered={needs.buyer > 0 ? buyerQaCounts(db, rfp_id).answered : 0} />;
}
