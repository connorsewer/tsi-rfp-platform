import { asc, eq } from "drizzle-orm";
import { AutoRefresh } from "@/components/extract/auto-refresh";
import { MatrixView } from "@/components/matrix/matrix-view";
import { PageFrame } from "@/components/tsi/page-header";
import { getDb } from "@/lib/domain/db";
import { requirements, rfp_opportunities } from "@/lib/domain/schema";
import { estimatedDraftCostUsd } from "@/lib/draft/batch";
import { buyerMatrix, linkSuggestions, matrixPlaces } from "@/lib/export/matrix";
import { latestNotesJob, notesToDraft } from "@/lib/export/matrix-draft";
import { placementState } from "@/lib/export/compliance-suggest";
import { isJobLive } from "@/lib/extract/jobs";
import { usdFine } from "@/lib/format/money";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { peopleNames } from "@/lib/people/roster";
import { approveMatrixNoteAction, complyMatrixRowAction, draftMatrixNotesAction, editMatrixNoteAction, linkMatrixRowAction, printMatrixRowAction, switchMatrixAction, unlinkMatrixRowAction } from "./actions";
import { rowsAsWords } from "@/lib/text/rich";
import { rowNamesFor } from "@/lib/extract/row-name-db";
import { pickerLabel } from "@/lib/extract/row-name";

export const metadata = { title: "Compliance matrix · Signet" };
export const dynamic = "force-dynamic";

/**
 * D-298. Draft › Compliance matrix: what the matrix in the response says, row by row, while the
 * response is drafted. Opened from Draft, Triage › Requirements and Submit.
 */
export default async function MatrixPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/matrix">) {
  const { rfp_id } = await params;
  await showViewerTimes();
  const db = getDb();
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const m = buyerMatrix(db, rfp_id);
  const names = peopleNames(db);
  const suggested = linkSuggestions(db, rfp_id, placementState(db, rfp_id).suggested);
  const toDraft = notesToDraft(db, rfp_id).length;
  const each = toDraft ? await estimatedDraftCostUsd(db, rfp_id) : null;
  const job = latestNotesJob(db, rfp_id);
  const drafting = isJobLive(job) ? (job?.progress_message ?? "starting") : null;
  const named = rowNamesFor(db, rfp_id);
  const answerers = db
    .select()
    .from(requirements)
    .where(eq(requirements.rfp_id, rfp_id))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => r.kind === "question" || r.kind === "heading")
    .map((r) => ({ value: r.requirement_id, label: r.kind === "heading" ? r.requirement_text : pickerLabel(named.get(r.requirement_id) ?? `#${r.ordinal + 1}`, rowsAsWords(r.requirement_text), 120) }));
  return (
    <PageFrame width="full">
      <AutoRefresh active={!!drafting} />
      {/* No title of its own, like Draft's other views: the stage bar's lit tab names the page. */}
      <div className="flex flex-col gap-6">
        <MatrixView
          rfpId={rfp_id}
          on={m.settings.on}
          after={m.settings.after}
          places={matrixPlaces(db, rfp_id)}
          rows={m.rows.map((r) => ({
            ...r,
            links: r.links.map((l) => ({ ...l, by: actorName(l.confirmed_by, names) })),
            note: r.note ? { ...r.note, approved_by: r.note.approved_by ? actorName(r.note.approved_by, names) : null } : null,
            suggested: suggested.get(r.id) ?? [],
          }))}
          answerers={answerers}
          toDraft={toDraft}
          cost={each ? `about ${usdFine(each * toDraft)}` : null}
          drafting={drafting}
          acts={{
            switchOn: switchMatrixAction,
            print: printMatrixRowAction,
            comply: complyMatrixRowAction,
            link: linkMatrixRowAction,
            unlink: unlinkMatrixRowAction,
            draftNotes: draftMatrixNotesAction,
            editNote: editMatrixNoteAction,
            approveNote: approveMatrixNoteAction,
          }}
        />
      </div>
    </PageFrame>
  );
}
