import { RequirementsView } from "@/components/extract/requirements-view";
import { getDb } from "@/lib/domain/db";
import { requirementsView } from "@/lib/extract/requirements-view";
import { emailOn } from "@/lib/email/setting";
import { draftHolds } from "@/lib/extract/list-gate";
import { me } from "@/lib/shell/me";
import { teamFeaturesOn } from "@/lib/shell/team-features-on";
import { addPassageRowAction, confirmDestinationsAction, undoConfirmPlacesAction, readPlacesAction, undoReadPlacesAction, setDestinationAction, setRowDestinationsAction, undoRowDestinationsAction, setHeadingPrintAction, setQuestionPrintAction, addArtifactAction, addRequirementAction, askGateExpertsAction, sendToDepartmentAction, assignRowOwnersAction, checkRowsAction, setRowExpertsAction, changeKindsAction, setLevelsAction, setCategoriesAction, confirmListAction, confirmWordsAction, editRequirementAction, joinRowsAction, joinWithNextAction, makeOneGateAction, separateGatesAction, moveRowsAction,
  movePreviewAction, unmoveRowsAction, markGateAction, unjoinRowsAction, splitRowAction, unsplitRowAction, proposeFactAction, readLibraryCoverage, recordGateDisposition, recordSuggestedGatesAction, unrecordSuggestedGatesAction, removeRequirementAction, restoreRowAction, rereadAction, setGateGroupAction, undoGateGroupAction, unmarkGateAction, unmarkKindsAction, sendExpertDocumentAction, closeExpertDocumentAction, newExpertDocumentLinkAction } from "./actions";
import { documentStatuses } from "@/lib/review/expert-document-view";
import { sendTargets } from "@/lib/review/expert-document-targets";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesRfpEdits } from "@/lib/shell/who-can";
import { people } from "@/lib/domain/schema";
import { matrixSettings, printedMatrix } from "@/lib/export/matrix";
import { writingTeam } from "@/lib/write/owners";
import { gatesExportText, recordGatesCopy } from "./gates-export/actions";
import { departmentsView, departmentWords } from "@/lib/people/departments";
import { SLOW_READ_MS, timed } from "@/lib/log/timed";
import { formReminders } from "@/lib/forms/form-reminders";

export const metadata = { title: "Requirements · Signet" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/package.md Requirements (WO-UI-23): the table, the Gates filter and the gate sheet. */
export default async function RequirementsPage({ params }: PageProps<"/rfps/[rfp_id]/requirements">) {
  await showViewerTimes();
  const signed = await me();
  const { rfp_id } = await params;
  const canWrite = await seesRfpEdits(getDb(), rfp_id);
  const team = teamFeaturesOn();
  // D-205: who an owner can be, as Draft's picker lists them: the signed-in person first.
  const you = { id: signed.actorId, name: `${signed.name} (you)`, department: null };
  const owners = canWrite ? [you, ...getDb().select({ id: people.person_id, name: people.name, department: people.department }).from(people).orderBy(people.name).all()] : [];
  // D-302: a question's Writer comes from the writing team; an instruction's person and an expert can be anyone.
  const writers = canWrite ? [you, ...writingTeam(getDb()).filter((p) => p.id !== signed.personId)] : [];
  // D-270: the files and sections sent whole to experts, and, for a writer, what Send to an expert can send.
  const docs = timed("requirements", "expert files read", () => documentStatuses(getDb(), rfp_id), () => ({ rfp_id }), SLOW_READ_MS).map((d) => ({
    id: d.document.expert_document_id,
    title: d.document.title,
    person: { id: d.document.person_id, name: d.person_name },
    kind: d.document.ask_kind,
    answered: d.answered,
    total: d.total,
    open: d.open,
    cannot: d.cannot,
    due_at: d.due_at,
    finished_at: d.document.finished_at,
    finished_note: d.document.finished_note,
    closed_at: d.document.closed_at,
  }));
  const matrix = matrixSettings(getDb(), rfp_id);
  // The list's read, once per load and once per act that sends the page again. With the act's own line ("act ran") and
  // the request's total in Railway's HTTP log, and the slow reads here and in the layouts (SLOW_READ_MS), the rest is
  // drawing and sending the page (about 7 MB on PECO).
  const data = timed("requirements", "list read", () => requirementsView(getDb(), rfp_id), (d) => ({ rfp_id, rows: d.rows.length }));
  return (
    <RequirementsView
      rfpId={rfp_id}
      data={data}
      actorId={signed.actorId}
      actorName={signed.name}
      record={recordGateDisposition}
      suggestedActs={canWrite ? { record: recordSuggestedGatesAction, unrecord: unrecordSuggestedGatesAction } : undefined}
      readCoverage={canWrite ? readLibraryCoverage : undefined}
      confirm={canWrite ? confirmListAction : undefined}
      confirmWords={canWrite ? confirmWordsAction : undefined}
      gated={timed("requirements", "draft holds read", () => draftHolds(getDb(), rfp_id), () => ({ rfp_id }), SLOW_READ_MS)}
      people={owners}
      writers={writers}
      // A viewer sees the list without the acts (the acts refuse a viewer anyway).
      edit={!canWrite ? undefined : { add: addRequirementAction, save: editRequirementAction, remove: removeRequirementAction, restore: restoreRowAction, addArtifact: addArtifactAction, kinds: changeKindsAction, unmarkKinds: unmarkKindsAction, levels: setLevelsAction, categories: setCategoriesAction, join: joinWithNextAction, split: splitRowAction, unsplit: unsplitRowAction, joinRows: joinRowsAction, unjoinRows: unjoinRowsAction, oneGate: makeOneGateAction, separateGates: separateGatesAction, moveRows: moveRowsAction, previewMove: movePreviewAction, addPassage: addPassageRowAction, unmoveRows: unmoveRowsAction, reread: rereadAction, propose: proposeFactAction, owner: assignRowOwnersAction, ...(team ? { expert: setRowExpertsAction } : {}), check: checkRowsAction, markGate: markGateAction, unmarkGate: unmarkGateAction, setGroup: setGateGroupAction, unsetGroup: undoGateGroupAction, ...(team ? { askExperts: askGateExpertsAction, sendDepartment: sendToDepartmentAction } : {}), place: setDestinationAction, placeRows: setRowDestinationsAction, unplaceRows: undoRowDestinationsAction, confirmPlaces: confirmDestinationsAction, readPlaces: readPlacesAction, unreadPlaces: undoReadPlacesAction, unconfirmPlaces: undoConfirmPlacesAction, printHeading: setHeadingPrintAction, printQuestion: setQuestionPrintAction }}
      emailOn={canWrite && emailOn(getDb())}
      departments={canWrite ? departmentsView(getDb()).map((d) => ({ id: d.department_id, name: d.name, key: d.key, members: d.members.length })) : undefined}
      gatesExport={canWrite ? { text: gatesExportText, recordCopy: recordGatesCopy, words: departmentWords(getDb()) } : undefined}
      matrix={{ on: matrix.on, after: matrix.after?.label ?? null, empty: timed("requirements", "matrix read", () => printedMatrix(getDb(), rfp_id), () => ({ rfp_id }), SLOW_READ_MS)?.rows.length === 0, canWrite }}
      formReminders={canWrite ? timed("requirements", "form reminders read", () => formReminders(getDb(), { actor_id: signed.actorId, person_id: signed.personId }, rfp_id), () => ({ rfp_id }), SLOW_READ_MS) : undefined}
      // D-636: expert work is hidden with the team features (D-619), so its acts and its sent documents are not handed down.
      experts={!team ? undefined : canWrite ? { targets: timed("requirements", "send targets read", () => sendTargets(getDb(), rfp_id), () => ({ rfp_id }), SLOW_READ_MS), docs, send: sendExpertDocumentAction, close: closeExpertDocumentAction, newLink: newExpertDocumentLinkAction } : { targets: null, docs }}
    />
  );
}
