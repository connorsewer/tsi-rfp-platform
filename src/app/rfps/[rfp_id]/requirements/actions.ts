"use server";

import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { movePreview } from "@/lib/extract/requirement-previews";
import { writer } from "@/lib/shell/me";

/**
 * Requirements' buttons, and Today's gate form. Each act is defined once in
 * `lib/extract/requirement-actions.ts`; these keep the arguments the page hands
 * over and turn them into the definition's input.
 */

export interface GateActionResult {
  ok: boolean;
  message: string;
}

const field = (formData: FormData, name: string) => String(formData.get(name) ?? "");
/** A heading's level as the form sends it ("2"), or null. */
const level = (formData: FormData) => Number(formData.get("heading_level")) || null;
const requirementFields = (formData: FormData) => ({
  text: field(formData, "text"),
  label: field(formData, "label") || null,
  mandatory_level: field(formData, "mandatory_level"),
  kind: field(formData, "kind"),
  heading_level: level(formData),
});

/** A number the form sends, 0 when it was left blank (which takes it off), or left out when the form didn't send the field. */
const amount = (formData: FormData, name: string) => {
  if (!formData.has(name)) return undefined;
  const v = field(formData, name).replace(/,/g, "").trim();
  return v === "" ? 0 : Number(v);
};
const text = (formData: FormData, name: string) => (formData.has(name) ? field(formData, name) : undefined);
/** D-209: the details the Correct form sends with the words. */
const detailFields = (formData: FormData) => ({
  category: text(formData, "category"),
  response_type: text(formData, "response_type"),
  character_limit: amount(formData, "character_limit"),
  page_limit: amount(formData, "page_limit"),
  evaluation_weight: amount(formData, "evaluation_weight"),
  answer_sheet: text(formData, "answer_sheet"),
  answer_cell: text(formData, "answer_cell"),
});

/** The only UI path to a final disposition. A person and a rationale, every time. */
export const recordGateDisposition = serverAction("gate_record", (rfp_id: string, formData: FormData) => ({ rfp_id, gate_id: field(formData, "gate_id"), final_disposition: field(formData, "final_disposition"), notes: field(formData, "notes") }));

/** Upload-to-draft P2b-2: the gates Signet suggested as met, in one press; the checked ones, or every one when none is named. */
export const recordSuggestedGatesAction = serverAction("gate_record_suggested", (rfp_id: string, gate_ids?: string[], notes?: string) => ({ rfp_id, ...(gate_ids ? { gate_ids } : {}), ...(notes?.trim() ? { notes } : {}) }));
/** That press's Undo, gate by gate. */
export const unrecordSuggestedGatesAction = serverAction("gate_record_suggested_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-021: attach the library's current file for a required artifact. Refuses expired or replaced files. */
export const attachArtifactFile = serverAction("artifact_attach_file", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id"), content_item_id: field(formData, "content_item_id") }));

/** D-021: provided some other way (a signed form, a notarized page). The person's word is the record. */
export const markArtifactProvidedAction = serverAction("artifact_mark_provided", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id") }));

export const clearArtifactAction = serverAction("artifact_clear", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id") }));

/** D-024: the people whose resumes or bios go in, one current file each. */
export const attachKeyPersonnelAction = serverAction("artifact_attach_people", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id"), content_item_ids: formData.getAll("content_item_id").map(String).filter(Boolean) }));

/** A question extraction missed, added by a person. */
export const addRequirementAction = serverAction("requirement_add", (rfp_id: string, formData: FormData) => ({ rfp_id, after: field(formData, "after") || null, ...requirementFields(formData), ...(field(formData, "question_print") === "false" ? { question_print: false } : {}) }));

/** A question extraction got wrong, corrected in place. A re-run keeps the correction. */
export const editRequirementAction = serverAction("requirement_edit", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), ...requirementFields(formData), ...detailFields(formData) }));

/** D-209: a question or an instruction made a gate by hand. */
export const markGateAction = serverAction("gate_add", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), department_id: field(formData, "department_id") || null }));

/** D-584: the group that answers the picked gates; an empty department puts Signet's suggestion back. */
export const setGateGroupAction = serverAction("gate_set_group", (rfp_id: string, formData: FormData) => ({ rfp_id, gate_ids: field(formData, "gate_ids").split(",").filter(Boolean), department_id: field(formData, "department_id") || null }));
export const undoGateGroupAction = serverAction("gate_set_group_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-235, D-302: open gates to the person picked, on their one link. The ids come comma-separated in `requirement_ids`. */
export const askGateExpertsAction = serverAction("gate_ask_experts", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean),
  sme_person_id: field(formData, "sme_person_id") || null,
  due: field(formData, "due") || null,
}));

/** D-409: open gates to one department as a whole. The ids come comma-separated in `requirement_ids`. */
export const sendToDepartmentAction = serverAction("department_send", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean),
  department_id: field(formData, "department_id"),
  due: field(formData, "due") || null,
}));

/** D-209: a gate a person made, taken off while nobody has decided it. */
/** D-402: the picked "Select one" rows made one gate; the toast's Undo and the gate's own "Undo: make 4 gates again" take it back. */
export const makeOneGateAction = serverAction("gate_make_one_choice", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean) }));
export const separateGatesAction = serverAction("gate_make_one_choice_undo", (rfp_id: string, gate_id: string) => ({ rfp_id, gate_id }));

export const unmarkGateAction = serverAction("gate_remove", (rfp_id: string, formData: FormData) => ({ rfp_id, gate_id: field(formData, "gate_id") }));

/** Several requirements' kind at once: the ids come comma-separated in `requirement_ids`. */
export const changeKindsAction = serverAction("requirement_set_kinds", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean), kind: field(formData, "kind"), heading_level: level(formData), level_chosen: formData.get("level_chosen") === "1" }));

export const setCategoriesAction = serverAction("requirement_set_categories", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean), category: field(formData, "category") }));
export const setLevelsAction = serverAction("requirement_set_levels", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean), mandatory_level: field(formData, "mandatory_level") }));

/** D-545: `anyway` reads now, past scanned pages still being read. */
export const rereadAction = serverAction("rfp_read_again", (rfp_id: string, anyway?: boolean) => ({ rfp_id, ...(anyway ? { anyway: true } : {}) }));

/** D-205: one owner for the rows picked, or the open row; an empty `owner_id` clears it. The ids come comma-separated in `requirement_ids`. */
export const assignRowOwnersAction = serverAction("owner_assign_rows", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean),
  owner_id: field(formData, "owner_id").trim() || null,
  reason: field(formData, "reason") || null,
}));

/** D-523: rows ticked as worked through, or the tick taken off. The ids come comma-separated in `requirement_ids`. */
export const checkRowsAction = serverAction("requirement_check", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean), checked: field(formData, "checked") === "true" }));

/**
 * D-509: the expert for the rows picked, or the open row. `expert` is "person:<id>", "department:<id>" or "none". The ids
 * come comma-separated in `requirement_ids`.
 */
export const setRowExpertsAction = serverAction("requirement_expert_set", (rfp_id: string, formData: FormData) => {
  const [kind, id] = (() => {
    const v = field(formData, "expert");
    const at = v.indexOf(":");
    return at < 0 ? [v, ""] : [v.slice(0, at), v.slice(at + 1)];
  })();
  return {
    rfp_id,
    requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean),
    person_id: kind === "person" ? id : null,
    department_id: kind === "department" ? id : null,
    none: kind === "none" ? true : null,
  };
});

/** A soft remove, refused while a draft, an expert question or a gate depends on it. */
export const removeRequirementAction = serverAction("requirement_remove", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id") }));

/** D-352: a removed row put back on the list, from the note under its file or the Remove toast's Undo. */
export const restoreRowAction = serverAction("requirement_restore", (rfp_id: string, requirement_id: string) => ({ rfp_id, requirement_id }));

/** D-174: one question the extraction split in two, joined back into the row above. */
export const joinWithNextAction = serverAction("requirement_join_next", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), next_id: field(formData, "next_id") }));

/** D-262: one row cut in two at a word, in its own words; each part's kind as the dialog picked it. */
export const splitRowAction = serverAction("requirement_split", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_id: field(formData, "requirement_id"),
  at: Number(field(formData, "at")),
  first_kind: field(formData, "first_kind"),
  first_level: Number(formData.get("first_level")) || null,
  second_kind: field(formData, "second_kind"),
  second_level: Number(formData.get("second_level")) || null,
}));

/** D-282: a run of picked rows made one. The ids come comma-separated in `requirement_ids`. */
export const joinRowsAction = serverAction("requirement_join", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean) }));

/** D-282: the join taken back from its toast. */
export const unjoinRowsAction = serverAction("requirement_join_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));
export const unmarkKindsAction = serverAction("requirement_set_kinds_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));
export const changeKindsEachAction = serverAction("requirement_set_kinds_each", (rfp_id: string, marks: Array<{ kind: string; requirement_ids: string[] }>) => ({ rfp_id, marks }));

/** D-262: the split taken back from its toast. */
export const unsplitRowAction = serverAction("requirement_split_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-313, D-582: what the Move dialog sends: the picked rows, the heading, under it or after its section, and whether a heading brings its rows. */
const moveFields = (rfp_id: string, formData: FormData) => ({
  rfp_id,
  requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean),
  under: field(formData, "under"),
  place: field(formData, "place") === "after" ? ("after" as const) : ("under" as const),
  with_rows: field(formData, "with_rows") !== "false",
});

/** D-313: the picked rows moved under a heading, with the page's Undo. D-582: or after a section. */
export const moveRowsAction = serverAction("requirement_move", moveFields);

/** D-582. The Move dialog's line before the press: the rows that move, where they land and their new levels. Reads only. */
export async function movePreviewAction(rfp_id: string, formData: FormData): Promise<{ ok: boolean; message: string }> {
  const gate = await writer();
  if (!gate.ok) return { ok: false, message: gate.message };
  const p = movePreview(getDb(), moveFields(rfp_id, formData));
  return "says" in p ? { ok: true, message: p.says } : { ok: false, message: p.message };
}

export const unmoveRowsAction = serverAction("requirement_move_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-349: a passage the read left off the list as a page number or header, put on it as a boilerplate row. */
export const addPassageRowAction = serverAction("requirement_add_passage", (rfp_id: string, formData: FormData) => ({ rfp_id, passage_id: field(formData, "passage_id") }));

/** A form or attachment the instructions name that extraction missed. */
export const addArtifactAction = serverAction("artifact_add", (rfp_id: string, formData: FormData) => ({ rfp_id, name: field(formData, "name") }));

/** One the RFP doesn't ask for after all. Refused while it's marked provided. */
export const removeArtifactAction = serverAction("artifact_remove", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id") }));

/** D-069: reads the library against every question, in the background. Jev only; nothing is drafted. */
export const readLibraryCoverage = serverAction("requirement_read_coverage", (rfp_id: string) => ({ rfp_id }));

/** D-194 3e: a fact someone heard, proposed on a gate, for a super admin to confirm on Facts. */
export const proposeFactAction = serverAction("fact_propose", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  gate_id: field(formData, "gate_id"),
  statement: field(formData, "statement"),
  holder: field(formData, "holder"),
  said_by: field(formData, "said_by") || null,
}));

/** Parsing step 3 (D-196): a person's word that one file's requirements list matches the RFP. */
export const confirmListAction = serverAction("rfp_requirements_confirm", (rfp_id: string, formData: FormData) => ({ rfp_id, package_item_id: field(formData, "package_item_id") }));

/** Parsing step 4: a person's word that rows read from a scanned page match the page. The ids come comma-separated in `requirement_ids`. */
export const confirmWordsAction = serverAction("requirement_words_confirm", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean) }));

/** D-243: where a heading's questions, or one question's answer, go; an empty `destination` hands it back. */
export const setDestinationAction = serverAction("destination_set", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), destination: field(formData, "destination") || null }));

/** D-261: how a heading prints in the Word response; an empty `print` hands it back to the suggestion. */
export const setHeadingPrintAction = serverAction("heading_print_set", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), print: field(formData, "print") || null }));
/** D-342: whether a question's words are included above its answer in the Word response. */
export const setQuestionPrintAction = serverAction("requirement_question_print_set", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_id: field(formData, "requirement_id"), print: field(formData, "print") === "true" }));

/** D-532: the picked rows' place from the pick bar; ids comma-separated, an empty `destination` hands each back. */
export const setRowDestinationsAction = serverAction("destination_set_rows", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean), destination: field(formData, "destination") || null }));
export const undoRowDestinationsAction = serverAction("destination_set_rows_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));
/** D-243: the suggested places confirmed, for the rows in `requirement_ids` (comma-separated) or, when empty, every row. */
export const confirmDestinationsAction = serverAction("destinations_confirm", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean) }));
/** D-250: Confirm all's Undo, the rows it stored in `requirement_ids` (comma-separated), in one press. */
export const undoConfirmPlacesAction = serverAction("destinations_confirm_undo", (rfp_id: string, formData: FormData) => ({ rfp_id, requirement_ids: field(formData, "requirement_ids").split(",").filter(Boolean) }));
export const readPlacesAction = serverAction("destinations_read", (rfp_id: string) => ({ rfp_id }));
export const undoReadPlacesAction = serverAction("destinations_read_undo", (rfp_id: string, formData: FormData) => ({ rfp_id, ai_run_id: field(formData, "ai_run_id") }));

/** D-270: a file, or a heading's section, sent whole to one expert on their expert link (D-273). */
export const sendExpertDocumentAction = serverAction("expert_document_send", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  package_item_id: field(formData, "package_item_id") || null,
  heading_requirement_id: field(formData, "heading_requirement_id") || null,
  sme_person_id: field(formData, "sme_person_id"),
  others: field(formData, "others") || null,
  ask_kind: field(formData, "ask_kind") || null,
  due: field(formData, "due") || null,
}));

/** D-270: the review of a sent document closed; unanswered items come off the expert's link. */
export const closeExpertDocumentAction = serverAction("expert_document_close", (rfp_id: string, formData: FormData) => ({ rfp_id, expert_document_id: field(formData, "expert_document_id") }));

/** D-270: a new link for the expert a document went to, when theirs is lost. */
export const newExpertDocumentLinkAction = serverAction("expert_document_new_link", (rfp_id: string, formData: FormData) => ({ rfp_id, expert_document_id: field(formData, "expert_document_id") }));

/** D-401: an expert's file put in the bid for the form the person chose, from Review › Expert questions. */
export const addExpertCopyAction = serverAction("use_expert_copy", (rfp_id: string, expert_file_read_id: string, required_artifact_id: string) => ({ rfp_id, expert_file_read_id, required_artifact_id }));

/** D-401: that taken back from its own Undo. */
export const undoExpertCopyAction = serverAction("use_expert_copy_undo", (rfp_id: string, batch: string) => ({ rfp_id, batch }));

/** D-412: a form linked to its place in the RFP, with the pages the person set. */
export const linkFormAction = serverAction("artifact_link", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  required_artifact_id: field(formData, "required_artifact_id"),
  package_item_id: field(formData, "package_item_id"),
  heading_requirement_id: field(formData, "heading_requirement_id") || null,
  from_page: Number(field(formData, "from_page")),
  to_page: Number(field(formData, "to_page")),
}));

/** D-412: a form sent to one expert to fill in and send back. */
export const sendFormAction = serverAction("form_send", (rfp_id: string, formData: FormData) => ({
  rfp_id,
  required_artifact_id: field(formData, "required_artifact_id"),
  sme_person_id: field(formData, "sme_person_id"),
  due: field(formData, "due") || null,
}));

/** D-412: a form taken back from the expert who has it. */
export const takeBackFormAction = serverAction("form_take_back", (rfp_id: string, formData: FormData) => ({ rfp_id, required_artifact_id: field(formData, "required_artifact_id") }));
