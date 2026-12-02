import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { refusal } from "@/lib/actions/refusals";
import type { AiGateway } from "@/lib/ai-gateway/contracts";
import { allowanceUsedUp } from "@/lib/ask/spend";
import { allowancePeriod } from "@/lib/ai-gateway/spend";
import { startStep } from "@/lib/chain/steps";
import { scanReadWaiting } from "@/lib/ingest/passages/ocr-job";
import { GATE_FINAL_DISPOSITION, MANDATORY_LEVEL, RESPONSE_TYPE } from "@/lib/domain/enums";
import { REQUIREMENT_CATEGORIES } from "./details";
import { requirement_gates } from "@/lib/domain/schema";
import { attachLibraryDocument, chooseArtifactExhibit, clearArtifact, markArtifactProvided } from "@/lib/library/artifacts";
import { attachKeyPersonnel } from "@/lib/library/key-personnel";
import { undoExpertCopy, putExpertCopy } from "@/lib/review/expert-copy";
import { addRequiredArtifact, addRequirement, changeRequirementKinds, changeRequirementCategories, changeRequirementKindsEach, changeRequirementLevels, editRequirement, JOIN_MOST, joinRows, joinWithNext, KINDS, removeRequiredArtifact, removeRequirement, splitRow } from "./edit";
import { putBackRow, unjoinRows, unmarkKinds, unsplitRow } from "./requirement-undo";
import { takeOffList, undoTakeOff } from "./not-in-new-version";
import { MOVE_MOST, MOVE_PLACES, moveRequirements, TOP_OF_LIST, unmoveRequirements } from "./move";
import { addPassageRow } from "./add-passage";
import { GATE_DISPOSITION_OPTIONS } from "./gate-choices";
import { markGate, unmarkGate } from "./gate-mark";
import { setGateGroups, undoGateGroups } from "./gate-group-set";
import { makeOneGate, separateGates } from "./gate-group";
import { decideGate, type GateFinalDisposition } from "./gates";
import { recordSuggestedGates, unrecordSuggestedGates } from "./gate-suggested";
import { confirmList } from "./list-confirm";
import { confirmDestinations, undoConfirm, DESTINATION_WORDS, readPlaces, setDestination, setDestinations, undoPlacesRead, undoSetDestinations } from "./destinations";
import { ANSWER_DESTINATION, HEADING_PRINT } from "@/lib/domain/enums";
import { PRINT_WORDS, setHeadingPrint } from "./heading-print";
import { setQuestionPrint } from "./question-print";
import { confirmWords } from "./text-check";
import * as P from "./requirement-previews";

/**
 * Requirements, defined once. The page's buttons serve these through
 * `serverAction` in `app/rfps/[rfp_id]/requirements/actions.ts`, and Today's gate form through the
 * same lines; Ask and outside agents run the same definitions. Each refuses a closed RFP before it
 * runs. A gate's disposition and a form marked provided outside the library are a person's claims
 * (rule 12, fork 2), so they are confirm-class; recording the suggested passes together is a batch
 * of them, on the line.
 */
type Said = { ok: boolean; message: string };

// What each field is, and where its id is found: the words Ask's tools carry.
const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The requirement's id, from the RFP's Requirements page.");
const required_artifact_id = z.string().min(1).describe("The form or exhibit's id, from the RFP's Requirements page on ?filter=artifacts.");
const gate_id = z.string().min(1).describe("The gate's id, from its row's gate on the RFP's Requirements page (?filter=gates lists every gate).");
/** The RFP's pages and Today, which lists the questions and gates waiting on someone. */
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

/** A requirement's words and fields, as the Add and Correct forms send them. */
const fields = {
  text: z.string().describe("The requirement's words, or a heading's own words."),
  label: z.string().nullish().describe("Its number as the RFP gives it (\"3.2.1\"), or null for none."),
  mandatory_level: z.string().describe(`Its requirement level: one of ${MANDATORY_LEVEL.join(", ")}.`),
  kind: z.string().describe(`One of ${KINDS.join(", ")}.`),
  heading_level: z.number().int().nullish().describe("The heading's level, 1 to 4, when kind is heading, or null for any other kind."),
};

/** D-209: the details a correction may also set; each one left out stays as it is. */
const details = {
  category: z.string().nullish().describe(`Its category, one of ${REQUIREMENT_CATEGORIES.join(", ")}, or null to keep the one it has.`),
  response_type: z.string().nullish().describe(`The kind of answer it takes, one of ${RESPONSE_TYPE.join(", ")}, or null to keep the one it has.`),
  character_limit: z.number().int().nullish().describe("Its character limit; 0 takes the limit off, or null to keep the one it has."),
  page_limit: z.number().nullish().describe("Its page limit; 0 takes the limit off, or null to keep the one it has."),
  evaluation_weight: z.number().nullish().describe("Its evaluation weight, 1 to 100; 0 takes the weight off, or null to keep the one it has."),
  answer_sheet: z.string().nullish().describe("The sheet its answer fills, with answer_cell; both empty strings take the cell off, or null to keep the one it has."),
  answer_cell: z.string().nullish().describe("The cell its answer fills, like B12, with answer_sheet; an empty string takes it off, or null to keep the one it has."),
};

/** The app's gateway unless an eval run stores or replays a run's calls; loaded only when a run starts. */
const gatewayOf = async (g: AiGateway | undefined) => g ?? (await import("@/lib/ai-gateway/index")).gateway;

export const REQUIREMENT_ACTIONS = {
  /** The only UI path to a final disposition. A person and a rationale, every time. */
  gate_record: defineAction({
    name: "gate_record",
    title: "Record a gate's decision",
    describe: "Records a person's decision on one gate requirement, with their rationale.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, gate_id, final_disposition: z.string(), notes: z.string() }),
    // The disposition and its rationale are the person's, on Ask's card drawn as the page's gate form.
    person: [
      { name: "final_disposition", label: "Decision", kind: "choice", required: true, options: GATE_DISPOSITION_OPTIONS },
      { name: "notes", label: "Rationale", required: true },
    ],
    form: "gate",
    preview: (i, { db }) => P.gatePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      if (!GATE_FINAL_DISPOSITION.includes(i.final_disposition as GateFinalDisposition)) return { ok: false, message: "Choose a decision." };
      // package.md: the rationale is required (rule 12 acts carry a reason). decideGate itself still accepts none.
      if (!i.notes.trim()) return { ok: false, message: "Say how it was decided. The reason stays on the record with your name." };
      const gate = db.select({ rfp_id: requirement_gates.rfp_id }).from(requirement_gates).where(eq(requirement_gates.gate_id, i.gate_id)).get();
      if (!gate || gate.rfp_id !== i.rfp_id) return { ok: false, message: "That gate is gone. Reload and try again." };
      const result = decideGate(db, { gate_id: i.gate_id, final_disposition: i.final_disposition as GateFinalDisposition, decided_by: principal.actor_id, notes: i.notes });
      if (!result.ok) return { ok: false, message: result.error ?? "Could not record that decision." };
      return { ok: true, message: "Gate decision recorded." };
    },
  }),

  /** D-209: any question or instruction made a gate by a person, open until someone decides it through gate_record. */
  gate_add: defineAction({
    name: "gate_add",
    title: "Make a requirement a gate",
    describe: "Makes a question or an instruction a gate, open until a person records its decision.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id,
      department_id: z.string().nullish().describe("D-584: the department that answers the gate, a department id from People, as the person chose it. Null when the person did not name one: the gate then shows Signet's suggested department. Never guess a department for the person."),
    }),
    preview: (i, { db }) => P.gateMarkPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => markGate(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-584: the group that answers one or many gates, as a person chose it; null puts Signet's suggestion back. */
  gate_set_group: defineAction({
    name: "gate_set_group",
    title: "Set the department that answers gates",
    describe: "Sets the department on People that answers one or many gates, as the person chose it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      gate_ids: z.array(z.string().min(1)).min(1).describe("Each gate's id, from the RFP's Requirements page."),
      department_id: z.string().nullable().describe("The department id from People that the person named, or null to go back to Signet's suggestion."),
    }),
    preview: (i, { db }) => P.gateGroupPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => setGateGroups(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-209: a gate a person made, taken off while nobody has decided it. A gate the system suggested is recorded as not a gate instead. */
  gate_remove: defineAction({
    name: "gate_remove",
    title: "Remove a requirement as a gate",
    describe: "Removes a gate a person made while nobody has recorded a decision on it, and keeps the row on the list as a requirement.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, gate_id }),
    preview: (i, { db }) => P.gateUnmarkPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unmarkGate(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-402: a "Select one" group a person makes one gate: the first row keeps its gate and lists every choice, and the
   * others are recorded Not a gate under the person's name. The person names the rows, so it is a card they press.
   */
  gate_make_one_choice: defineAction({
    name: "gate_make_one_choice",
    title: "Make choose-one gates one gate",
    describe: "Makes gates that are choices of one Select one item into one gate that lists each choice, and records the others Not a gate.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "gate_make_one_choice_undo" },
    input: z.object({
      rfp_id,
      requirement_ids: z
        .array(z.string().min(1))
        .min(2)
        .max(12)
        .describe("Each choice row's id, from the RFP's Requirements page: the rows the person named or selected, all open gates under one heading. Never guess which rows are choices."),
    }),
    preview: (i, { db }) => P.oneGatePreview(db, i),
    person: [],
    refresh: rfpAndToday,
    run: (i, { db, principal }) => makeOneGate(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-402: "Undo: make 4 gates again", on the gate and in Ask, while no expert is asked about the one gate. */
  gate_make_one_choice_undo: defineAction({
    name: "gate_make_one_choice_undo",
    title: "Make a one-choice gate separate gates again",
    describe: "Makes a gate that lists choices into separate gates again, each open, while no expert is asked about it.",
    lasting: "The gates stay separate until someone makes them one gate again.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "gate_make_one_choice" },
    input: z.object({ rfp_id, gate_id }),
    preview: (i, { db }) => P.separateGatesPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => separateGates(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-243: where a heading's questions, or one question's answer, go; null hands it back to its heading or the suggestion. */
  destination_set: defineAction({
    name: "destination_set",
    title: "Set where an answer goes",
    describe: "Sets where one question's answer goes, or where the answers under a heading go, such as the buyer's spreadsheet.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The heading's or question's id, from the RFP's Requirements page."),
      destination: z
        .string()
        .nullable()
        .describe(`One of ${ANSWER_DESTINATION.map((d) => `${d} (${DESTINATION_WORDS[d]})`).join(", ")}; null hands the row back to its heading's place or the suggestion.`),
    }),
    preview: (i, { db }) => P.destinationPreview(db, i),
    run: (i, { db, principal }): Said => setDestination(db, principal, i),
  }),

  /** D-532: where the picked headings' and questions' answers go, from the pick bar's Goes in; null hands each back. */
  destination_set_rows: defineAction({
    name: "destination_set_rows",
    title: "Set where answers go on several rows",
    describe: "Sets where the answers go for several headings and questions at once, such as Word first and then the buyer's spreadsheet.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).max(5000).describe("Each heading's or question's id, from the RFP's Requirements page."),
      destination: z
        .string()
        .nullable()
        .describe(`One of ${ANSWER_DESTINATION.map((d) => `${d} (${DESTINATION_WORDS[d]})`).join(", ")}; null hands each row back to its heading's place or the suggestion.`),
    }),
    preview: (i, { db }) => P.destinationRowsPreview(db, i),
    run: (i, { db, principal }) => setDestinations(db, principal, i),
  }),

  /** D-532: the page's Undo on Goes in's toast, the whole press at once; Ask's Undo this turn reverses each place through its event. */
  destination_set_rows_undo: defineAction({
    name: "destination_set_rows_undo",
    title: "Undo a Goes in on several rows",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    run: (i, { db, principal }) => undoSetDestinations(db, principal, i),
  }),

  /** D-584: the page's Undo on Change department's toast, the whole press at once; Ask's Undo this turn reverses each gate through its event. */
  gate_set_group_undo: defineAction({
    name: "gate_set_group_undo",
    title: "Undo a Change department on several gates",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    run: (i, { db, principal }) => undoGateGroups(db, principal, i),
  }),

  /** D-261: how a heading prints in the Word response; null hands it back to the suggestion. */
  heading_print_set: defineAction({
    name: "heading_print_set",
    title: "Set where a heading goes in the proposal",
    describe: "Sets whether one of the RFP's headings is in the table of contents, in the Word response only, or not included.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The heading's id, from the RFP's Requirements page."),
      print: z
        .string()
        .nullable()
        .describe(`One of ${HEADING_PRINT.map((p) => `${p} (${PRINT_WORDS[p]})`).join(", ")}; null hands the heading back to the suggestion.`),
    }),
    preview: (i, { db }) => P.headingPrintPreview(db, i),
    run: (i, { db, principal }): Said => setHeadingPrint(db, principal, i),
  }),

  /** D-342: whether a question's words print above its answer in the Word response. */
  requirement_question_print_set: defineAction({
    name: "requirement_question_print_set",
    title: "Include or leave out a question's words",
    describe: "Sets whether one question's words and number are included above its answer in the Word response, or only its answer is, in its place under its heading.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id: z.string().min(1).describe("The question's id, from the RFP's Requirements page."),
      print: z.boolean().describe("True includes the question's words above its answer (the usual); false leaves them out, and writers still see them in Signet."),
    }),
    preview: (i, { db }) => P.questionPrintPreview(db, i),
    // Its card lands on Requirements, where the question's row is; the RFP's layout refreshes Draft and Writing too.
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}`],
    run: (i, { db, principal }): Said => setQuestionPrint(db, principal, i),
  }),

  /** D-243: a person's word that the suggested places stand, for the rows picked (a heading takes its section) or every row. */
  destinations_confirm: defineAction({
    name: "destinations_confirm",
    title: "Confirm where answers go",
    describe: "Confirms the suggested places nobody has set yet, under the headings or questions given or on the whole RFP, only when the person asks to confirm them.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string()).nullish().describe("Headings or questions to confirm, each heading with the rows under it, or null for every row on the RFP."),
    }),
    preview: (i, { db }) => P.destinationsConfirmPreview(db, i),
    run: (i, { db, principal }) => confirmDestinations(db, principal, i),
  }),

  /** D-250: the page's Undo on Confirm all's toast, in one press; Ask's own Undo this turn reverses each place through its event. */
  destinations_confirm_undo: defineAction({
    name: "destinations_confirm_undo",
    title: "Undo a Confirm all",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_ids: z.array(z.string()).max(5000) }),
    run: (i, { db, principal }) => undoConfirm(db, principal, i),
  }),

  /**
   * D-248: one fast read of the RFP's instructions for where they say answers go. What it finds is a
   * suggestion with the instruction's words beside it; nothing is confirmed, and a person's place stays.
   */
  destinations_read: defineAction({
    name: "destinations_read",
    title: "Check the instructions for where answers go",
    describe: "Reads the RFP's instructions for where they say answers go and suggests those places, quoting the instruction, without changing a place a person set.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.destinationsReadPreview(db, i),
    run: async (i, { db, principal, gateway }) => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      const r = await readPlaces(db, await gatewayOf(gateway), i.rfp_id, principal.correlation_id, principal);
      return { ok: r.status !== "failed", message: r.message, ...(r.status === "ok" && r.changed && r.ai_run_id ? { read: r.ai_run_id } : {}) };
    },
  }),

  /** The page's Undo on a read's toast; Ask's own Undo this turn reverses the read through its event. */
  destinations_read_undo: defineAction({
    name: "destinations_read_undo",
    title: "Undo a read of the instructions",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, ai_run_id: z.string().min(1) }),
    run: (i, { db, principal }) => undoPlacesRead(db, principal, i),
  }),

  /**
   * Upload-to-draft P2b-2: the gates Signet suggested as met, marked in one press under the person's name (Start's gates
   * card, Today and the Gates filter). Notes are optional (D-545: a record, never a stop). Undo goes gate by gate.
   */
  gate_record_suggested: defineAction({
    name: "gate_record_suggested",
    title: "Mark the gates Signet suggested as met",
    describe: "Marks the gates Signet suggested as met on an RFP, or the ones named, as met under the person's name; each gate is its own record.",
    // D-181 rule 12: AI never decides a gate. Ask puts the press on a card the person presses, as Start's gates card is.
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "gate_record_suggested_undo" },
    input: z.object({
      rfp_id,
      gate_ids: z.array(z.string().min(1)).nullish().describe("Only these gates, by id from the RFP's Requirements page on ?filter=gates, or null for every open gate Signet suggested as met."),
      notes: z.string().nullish().describe("The person's own words on how they checked, or null when they gave none; each gate then says Signet suggested it."),
    }),
    preview: (i, { db }) => P.suggestedGatesPreview(db, { rfp_id: i.rfp_id, gate_ids: i.gate_ids ?? undefined, notes: i.notes ?? undefined }),
    // The notes are the person's own words, written on the card if they write any.
    person: [{ name: "notes", label: "Notes (optional)" }],
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => recordSuggestedGates(db, { rfp_id: i.rfp_id, gate_ids: i.gate_ids ?? undefined, notes: i.notes ?? undefined, actor_id: principal.actor_id }),
  }),

  /** Upload-to-draft P2b-2: that press taken back from its Undo on a page, gate by gate; a gate changed since stays. */
  gate_record_suggested_undo: defineAction({
    name: "gate_record_suggested_undo",
    title: "Undo marking the suggested gates",
    describe: "Puts back the gates one press marked met together, each as it was; a gate someone changed since stays as it is.",
    lasting: "The gates stay as they are now until someone marks them again.",
    class: "do",
    who: "writer",
    undo: "none",
    back: { act: "gate_record_suggested" },
    input: z.object({ rfp_id, batch: z.string().min(1).describe("The press's batch, from the result of gate_record_suggested in this conversation or the gates card's Undo; never guess it.") }),
    preview: (i, { db }) => P.suggestedGatesUndoPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unrecordSuggestedGates(db, principal, i),
  }),

  /** D-021: the library's current file for a required form. Refuses expired or replaced files. */
  artifact_attach_file: defineAction({
    name: "artifact_attach_file",
    title: "Attach a library file to a form",
    describe: "Marks a required form or exhibit provided by the library's current file for it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id, content_item_id: z.string().min(1).describe("The library file's id, from the form's line on Requirements (library_has).") }),
    preview: (i, { db }) => P.attachFilePreview(db, i),
    run: (i, { db, principal }): Said => attachLibraryDocument(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-419: the RFP exhibit a person chose as a buyer's exhibit's file, the one the .zip carries under the buyer's name.
   * The person names the file; a file's name is never their word on which exhibit it is (R-322).
   */
  artifact_choose_file: defineAction({
    name: "artifact_choose_file",
    title: "Choose which exhibit goes out for a buyer's exhibit",
    describe: "Sets which of the RFP's own exhibits goes out for one of the buyer's exhibits, under the buyer's name for it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      required_artifact_id,
      exhibit_id: z.string().min(1).describe("The RFP exhibit file the person named, by its id from Exhibits. When they named none, ask which file first; never choose one by its name."),
    }),
    preview: (i, { db }) => P.chooseFilePreview(db, i),
    refresh: (i) => [`/rfps/${i.rfp_id}/plan`, `/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}/export`],
    run: (i, { db, principal }): Said => chooseArtifactExhibit(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-021: provided some other way (a signed form, a notarized page). The person's word is the record (fork 2: confirm). */
  artifact_mark_provided: defineAction({
    name: "artifact_mark_provided",
    title: "Mark a form provided outside the library",
    describe: "Records a person's word that a required form is provided some other way than a library file.",
    class: "confirm",
    who: "writer",
    undo: "none",
    back: { act: "artifact_clear" },
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.markProvidedPreview(db, i),
    // The press is the person's word; there is nothing else for them to fill.
    person: [],
    run: (i, { db, principal }): Said => markArtifactProvided(db, { ...i, actor_id: principal.actor_id }),
  }),

  artifact_clear: defineAction({
    name: "artifact_clear",
    title: "Clear a form's provided mark",
    describe: "Takes a required form or exhibit back to not provided, with its file or people.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.clearPreview(db, i),
    run: (i, { db, principal }): Said => clearArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-401: the file an expert sent back, put in the bid for the form the person chose: a copy goes in Exhibits,
   * the form points at it, and the form is marked provided. The person chooses the form, so it is a card (fork 2).
   */
  use_expert_copy: defineAction({
    name: "use_expert_copy",
    title: "Put an expert's file in the bid for a form",
    describe: "Adds the file an expert sent back to Exhibits as a copy, links it to the form the person chose, and marks that form provided.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      expert_file_read_id: z.string().min(1).describe("The expert's file, by its id from Review › Expert questions (files sent with an answer)."),
      // S2-152: the person names the form; a file's name is never their word on which form it fills.
      required_artifact_id: required_artifact_id.describe("The form the person named for this file, by its id from Requirements › Forms and exhibits. When they named none, ask which form first; never choose one for them."),
    }),
    preview: (i, { db }) => P.expertCopyPreview(db, i),
    // The press is the person's word that this is the form; there is nothing else for them to fill.
    person: [],
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}/exhibits`, `/rfps/${i.rfp_id}/content/review`],
    run: (i, { db, principal }) => putExpertCopy(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-401: "Use this copy" taken back from its own Undo: the form is not provided and the copy is off Exhibits. */
  use_expert_copy_undo: defineAction({
    name: "use_expert_copy_undo",
    title: "Undo putting an expert's file in the bid",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: (i) => [`/rfps/${i.rfp_id}/requirements`, `/rfps/${i.rfp_id}/exhibits`, `/rfps/${i.rfp_id}/content/review`],
    run: (i, { db, principal }): Said => undoExpertCopy(db, principal, i),
  }),

  /** D-024: the people whose resumes or bios go in, one current file each. */
  artifact_attach_people: defineAction({
    name: "artifact_attach_people",
    title: "Attach key personnel's files",
    describe: "Attaches the current resume or bio of each named person to a form that asks for key personnel.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      required_artifact_id,
      content_item_ids: z.array(z.string().min(1)).min(1).describe("Each person's file id, from the form's line on Requirements (people_files.on_file)."),
    }),
    preview: (i, { db }) => P.attachPeoplePreview(db, i),
    run: (i, { db, principal }): Said => attachKeyPersonnel(db, { ...i, actor_id: principal.actor_id }),
  }),

  requirement_add: defineAction({
    name: "requirement_add",
    title: "Add a requirement",
    describe: "Adds a requirement or heading the reading missed, under a given row or where its number falls.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      ...fields,
      after: z.string().nullish().describe("The id of the row to add it under, from the RFP's Requirements page, or null to place it by its number or at the end."),
      question_print: z.boolean().nullish().describe("For a question: false leaves its words out of the Word response, so only its answer is included (a place for text under a heading); true, or null for the usual, includes them."),
    }),
    preview: (i, { db }) => P.addPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => addRequirement(db, { ...i, actor_id: principal.actor_id, after: i.after ?? null }),
  }),

  /** D-349: a passage the read left off the list as a page number or header, put on it as a boilerplate row. */
  requirement_add_passage: defineAction({
    name: "requirement_add_passage",
    title: "Add a passage as a row",
    describe: "Puts a passage the reading left off the list as a page number or header on the list as a boilerplate row, where it reads in its file; it then leaves that list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, passage_id: z.string().min(1).describe("The passage's id, from the RFP's Requirements page (not_listed).") }),
    preview: (i, { db }) => P.addPassagePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => addPassageRow(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** A question extraction got wrong, corrected in place. A re-run keeps the correction. */
  requirement_edit: defineAction({
    name: "requirement_edit",
    title: "Correct a requirement",
    describe: "Changes a requirement's words, number, requirement level or type, and its category, answer type, limits, weight or answer cell.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, ...fields, ...details }),
    preview: (i, { db }) => P.editPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => editRequirement(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  requirement_set_kinds: defineAction({
    name: "requirement_set_kinds",
    title: "Mark requirements as one kind",
    describe: "Marks several requirements as one kind at once; a question with a draft or an expert question stays a question.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page."),
      kind: fields.kind,
      heading_level: fields.heading_level,
      level_chosen: z.boolean().nullish().describe("True only when the person chose this heading level themselves; a chosen level is the level the Word files use. Null when nobody chose it."),
    }),
    preview: (i, { db }) => P.kindsPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => changeRequirementKinds(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  /**
   * D-306: several rows' "How required" at once, from the pick bar's How required menu. Mandatory
   * decides the Submit compliance matrix and what blocks Submit, so Ask puts it on a card a person presses.
   */
  requirement_set_levels: defineAction({
    name: "requirement_set_levels",
    title: "Set the requirement level on requirements",
    describe: "Sets the requirement level on several requirements at once; Mandatory rows are the ones on the Submit list of mandatory requirements, so a person confirms it.",
    class: "show",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page."),
      mandatory_level: z.enum(MANDATORY_LEVEL).describe(`Their requirement level: one of ${MANDATORY_LEVEL.join(", ")}.`),
    }),
    preview: (i, { db }) => P.levelsPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => changeRequirementLevels(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * D-578: several rows' category at once, from Mark as. The category a gate on the row shows in the gates export,
   * and the one its group comes from when nobody chose an expert.
   */
  requirement_set_categories: defineAction({
    name: "requirement_set_categories",
    title: "Set the category on requirements",
    describe: "Sets the category on several requirements at once; a gate on the row shows it in the gates export, and it routes the gate when nobody chose an expert.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page."),
      category: z.enum(REQUIREMENT_CATEGORIES).describe(`Their category: one of ${REQUIREMENT_CATEGORIES.join(", ")}.`),
    }),
    preview: (i, { db }) => P.categoriesPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => changeRequirementCategories(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * "Read the RFP again", on Files and Requirements. The files, fields, requirements and forms
   * are read again with the current reader, keeping what a person confirmed (requirements as D-168).
   * D-182: charged to the person who starts it (fork 5).
   */
  rfp_read_again: defineAction({
    name: "rfp_read_again",
    title: "Read the RFP again",
    describe: "Reads the RFP's files, fields, requirements and forms again in a background run, keeping what people worked on.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, anyway: z.boolean().nullish().describe("True only when the person says to read now without waiting for scanned pages still being read; their requirements are read when they finish. Null when they did not say so."), }),
    preview: (i, { db }) => P.rereadPreview(db, i),
    lasting: "Reading again runs a model, charged to you, and requirements nobody worked on are replaced by what the reader finds now.",
    run: async (i, { db, principal, gateway }): Promise<Said & { anyway?: true }> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      // D-545: a wait on scanned pages is offered as a choice, never a stop: the page shows Read now.
      const scanning = i.anyway ? null : scanReadWaiting(db, i.rfp_id);
      if (scanning) return { ok: false, message: scanning, anyway: true };
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "reread", { after: "person", actor_id: principal.actor_id, anyway: !!i.anyway });
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * Read this file, on a file's row on Files: the read its type calls for, for that file alone. An addendum
   * is read for the buyer's answers and new questions; a file read for requirements, for requirements,
   * replacing only the untouched rows that came only from it (reread.ts). Charged to the person who starts it.
   */
  rfp_read_file: defineAction({
    name: "rfp_read_file",
    title: "Read this file again",
    describe: "Reads one file again in a background run, as its type calls for, and replaces only the untouched requirements that came only from it.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, package_item_id: z.string().min(1).describe("The file's id, from the RFP's Files page."), anyway: z.boolean().nullish().describe("True only when the person says to read now without waiting for scanned pages still being read; their requirements are read when they finish. Null when they did not say so."), }),
    preview: (i, { db }) => P.readFilePreview(db, i),
    lasting: "Reading the file runs a model, charged to you, and requirements from that file nobody worked on are replaced by what the reader finds now.",
    run: async (i, { db, principal, gateway }): Promise<Said & { anyway?: true }> => {
      if (await allowanceUsedUp(db, principal.actor_id)) return refusal("run_over_allowance", { period: allowancePeriod(db, principal.actor_id) });
      const scanning = i.anyway ? null : scanReadWaiting(db, i.rfp_id, i.package_item_id);
      if (scanning) return { ok: false, message: scanning, anyway: true };
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "reread", { after: "person", actor_id: principal.actor_id, file: i.package_item_id, anyway: !!i.anyway });
      return { ok: r.ok, message: r.message };
    },
  }),

  /**
   * Parsing step 3 (D-196): a person's word that one file's requirements list matches the RFP, read
   * beside its pages. A person's claim (rule 12), so confirm-class with no card: Ask names who does it
   * and where, and never confirms. Refused while the file isn't read whole or the two reads differ on a row.
   */
  rfp_requirements_confirm: defineAction({
    name: "rfp_requirements_confirm",
    title: "Confirm the requirements list",
    describe: "Records that a person checked one file's requirements list against the RFP and it is right, under their name.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, package_item_id: z.string().min(1).describe("The file's id, from the RFP's Requirements page.") }),
    refresh: rfpAndToday,
    run: (i, { db, principal }) => confirmList(db, { ...i, actor_id: principal.actor_id }),
  }),

  /**
   * A person's word that a row's words match the scanned page they were read from. A person's claim
   * (rule 12), so confirm-class with no card: Ask names who does it and where, and never confirms. The screen holds it
   * for Undo, so taking it back writes nothing; its event counts only when a person pressed it.
   */
  requirement_words_confirm: defineAction({
    name: "requirement_words_confirm",
    title: "Confirm a scanned row's words",
    describe: "Records that a person checked the words of rows read from a scanned page against the page and they match, under their name.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page.") }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => confirmWords(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** A soft remove, refused while a draft, an expert question or a gate depends on it. */
  requirement_remove: defineAction({
    name: "requirement_remove",
    title: "Remove a requirement",
    describe: "Takes a requirement off the list, which works only while no draft, expert question or gate depends on it.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id }),
    preview: (i, { db }) => P.removePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => removeRequirement(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  /** D-352: a row taken off the list goes back as it was. */
  requirement_restore: defineAction({
    name: "requirement_restore",
    title: "Put back a removed requirement",
    describe: "Puts a row someone removed back on the list as it was, with its type, level, place and page link, unless it was joined into another row.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id: requirement_id.describe("The removed row's id, from `removed` in the RFP's Requirements view.") }),
    preview: (i, { db }) => P.restorePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => putBackRow(db, principal, i),
  }),

  /**
   * D-524 PR 2: the questions the buyer's new version dropped (every citation on a file Signet no longer reads) come off
   * the list in one act, with their open expert questions and department asks. Drafts stay; Put back brings each back.
   */
  requirement_take_off_dropped: defineAction({
    name: "requirement_take_off_dropped",
    title: "Remove questions the new version dropped",
    describe: "Removes the questions that come only from replaced or unread files, with their open expert questions; a gate on one becomes Not a gate, and drafts stay.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(requirement_id).min(1).max(1000).describe("The rows to remove, from `dropped` on Files and checks: each must come only from a file Signet no longer reads and have no gate."),
    }),
    preview: (i, { db }) => P.takeOffDroppedPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => takeOffList(db, principal, i),
  }),

  /** D-524 PR 2: Take off the list taken back from its toast: the rows and their asks come back. */
  requirement_take_off_dropped_undo: defineAction({
    name: "requirement_take_off_dropped_undo",
    title: "Undo removing the questions the new version dropped",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => undoTakeOff(db, principal, i),
  }),

  /** D-174: one question the extraction split in two, joined back into the row above. */
  requirement_join_next: defineAction({
    name: "requirement_join_next",
    title: "Join with the next requirement",
    describe: "Joins this row and the row just below it, of any kind, into one row; the other one comes off the list.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, next_id: z.string().min(1).describe("The id of the row just below it, from the RFP's Requirements page.") }),
    preview: (i, { db }) => P.joinPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => joinWithNext(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  /** D-282, D-569: rows picked on the page, of any kind and anywhere in the RFP, made one row. */
  requirement_join: defineAction({
    name: "requirement_join",
    title: "Join rows into one",
    describe: "Makes any rows, of any kind and anywhere in the RFP, one row: the row with a draft or expert question, else a question, keeps its place and takes all the words.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(2).max(JOIN_MOST).describe("Each row's id, from the RFP's Requirements page: two or more rows, of any kind, anywhere in the list."),
    }),
    preview: (i, { db }) => P.joinRowsPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => joinRows(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  /** Upload-to-draft P2: Start's "not questions" card in one press, each row marked as its own guess, one Undo for all. */
  requirement_set_kinds_each: defineAction({
    name: "requirement_set_kinds_each",
    title: "Mark groups of requirements, each group as its own kind",
    describe: "Marks several groups of requirements, each as its own kind, in one change; a question with a draft or an expert question stays a question.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      marks: z
        .array(z.object({ kind: fields.kind, requirement_ids: z.array(z.string().min(1)).min(1).describe("Each requirement's id, from the RFP's Requirements page.") }))
        .min(1)
        .max(5)
        .describe("Each group: the kind to mark it, and its rows."),
    }),
    preview: (i, { db }) => P.kindsEachPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => changeRequirementKindsEach(db, { ...i, actor_id: principal.actor_id, via: principal.via }),
  }),

  /** Upload-to-draft P2: a Mark as press (one row, or a group on Start) taken back from its Undo: each row is as it was, unsure again where it was. */
  requirement_set_kinds_undo: defineAction({
    name: "requirement_set_kinds_undo",
    title: "Undo a change of kind",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unmarkKinds(db, principal, i),
  }),

  /** D-282: a join taken back from its toast on the page: the rows are separate again. */
  requirement_join_undo: defineAction({
    name: "requirement_join_undo",
    title: "Undo a join",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unjoinRows(db, principal, i),
  }),

  /** D-262: one row the reader cut wrong, split in two in its own words; the question part keeps the row's work. */
  requirement_split: defineAction({
    name: "requirement_split",
    title: "Split a requirement in two",
    describe: "Cuts a row's own words in two at a word, such as a heading joined to its paragraph; the part that is a question keeps the row's drafts and owner.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_id,
      second_starts: z.string().nullish().describe("The words the second part starts with, quoted from the row exactly; they must appear once in it, past its first word. Null only when at is given."),
      at: z.number().int().nullish().describe("Where the second part starts, as a character offset into the row's words, which the page sends; null to go by second_starts."),
      first_kind: z.string().describe(`The first part's kind: one of ${KINDS.join(", ")}.`),
      first_level: z.number().int().nullish().describe("The first part's heading level, 1 to 4, when it is a heading, or null for any other kind."),
      second_kind: z.string().describe(`The second part's kind: one of ${KINDS.join(", ")}.`),
      second_level: z.number().int().nullish().describe("The second part's heading level, 1 to 4, when it is a heading, or null for any other kind."),
    }),
    preview: (i, { db }) => P.splitPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => splitRow(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-262: a split taken back from its toast on the page: the two rows are one again. */
  requirement_split_undo: defineAction({
    name: "requirement_split_undo",
    title: "Undo a split",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unsplitRow(db, principal, i),
  }),

  /** D-313: picked rows moved under a heading, earlier or later in the list, keeping their words, page link and gates. D-349: or to the top of the list. */
  requirement_move: defineAction({
    name: "requirement_move",
    title: "Move rows or sections",
    describe: "Moves rows or a whole section under a heading, after a heading's section, or to the top of the list; each row keeps its words and gates.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({
      rfp_id,
      requirement_ids: z.array(z.string().min(1)).min(1).max(MOVE_MOST).describe("Each row's id, from the RFP's Requirements page: the rows to move, in any order; they keep the order they read in."),
      under: z.string().min(1).describe(`The id of the heading to move them under or after, from the RFP's Requirements page, or "${TOP_OF_LIST}" to put them at the top of the list, before the first row.`),
      place: z.enum(MOVE_PLACES).nullish().describe("under, or null for under: to the end of the heading's section, one level under it. after: right after the heading's whole section, the first moved heading taking that heading's level."),
      with_rows: z.boolean().nullish().describe("true, or null for true: a picked heading brings the rows of its section. false moves the heading alone."),
    }),
    preview: (i, { db }) => P.movePreview(db, { ...i, place: i.place ?? undefined, with_rows: i.with_rows ?? undefined }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => moveRequirements(db, { ...i, place: i.place ?? undefined, with_rows: i.with_rows ?? undefined, actor_id: principal.actor_id }),
  }),

  /** D-313: a move taken back from its toast on the page: the rows read where they did. */
  requirement_move_undo: defineAction({
    name: "requirement_move_undo",
    title: "Undo a move",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => unmoveRequirements(db, principal, i),
  }),

  /** A form or attachment the instructions name that extraction missed. */
  artifact_add: defineAction({
    name: "artifact_add",
    title: "Add a form or exhibit",
    describe: "Adds a required form or exhibit the reading missed, by its name.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, name: z.string().describe("The form or exhibit's name, as the RFP gives it.") }),
    preview: (i, { db }) => P.formAddPreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => addRequiredArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** One the RFP doesn't ask for after all. Refused while it's marked provided. */
  artifact_remove: defineAction({
    name: "artifact_remove",
    title: "Take a form off the list",
    describe: "Takes a required form or exhibit off the list, which works only while it is not marked provided.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, required_artifact_id }),
    preview: (i, { db }) => P.formRemovePreview(db, i),
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => removeRequiredArtifact(db, { ...i, actor_id: principal.actor_id }),
  }),

  /** D-069: reads the library against every question, in the background. Jev only; nothing is drafted. */
  requirement_read_coverage: defineAction({
    name: "requirement_read_coverage",
    title: "Check library coverage",
    describe: "Reads how well the library answers each of the RFP's questions, in a background run, and keeps the read.",
    class: "do",
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id }),
    preview: (i, { db }) => P.coveragePreview(db, i),
    lasting: "The read replaces the RFP's last library read, and each question it reads counts toward the day's library reads.",
    run: async (i, { db, principal, gateway }): Promise<Said> => {
      // Jev's reads have their own daily count, apart from anyone's week, so nothing is checked against the allowance first.
      const r = startStep(db, await gatewayOf(gateway), i.rfp_id, "coverage", { actor_id: principal.actor_id });
      return { ok: r.ok, message: r.message };
    },
  }),
};
