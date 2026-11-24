import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { FIELD_MAX_CHARS, fieldOffPreview, fieldSetPreview, putFieldBack, setAnswerField, takeFieldOff } from "./answer-fields";

/**
 * D-563. The other cells of a buyer's spreadsheet row (a second reference, a fee beside the answer), on the Draft row.
 * A value is what the buyer reads, so Ask offers it on an always-human card the person presses, worded from what the
 * person said or a record Ask read; setting it again is how it changes back. Taking a field off the row is the row's own
 * correction, which Undo this turn reverses; the page's Undo has a line act of its own.
 */
const rfp_id = z.string().min(1).describe("The RFP's id.");
const requirement_id = z.string().min(1).describe("The question's id, from the RFP's Answers page (its fields show under spreadsheet_fields).");
const cell = z.string().min(1).max(12).describe("The field's cell, from spreadsheet_fields on the RFP's Answers page, such as C4.");
const refresh = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}/drafting`, `/rfps/${i.rfp_id}/review/approve`, `/rfps/${i.rfp_id}/export`];

export const ANSWER_FIELD_ACTIONS = {
  answer_field_set: defineAction({
    name: "answer_field_set",
    title: "Fill a cell beside the answer",
    describe: "Sets the value of one of a question's other cells in the buyer's spreadsheet, under the buyer's header, as the answer's next version.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      requirement_id,
      version: z.number().int().positive().describe("The answer's newest version, from the open answer on the Answers page."),
      cell,
      value: z.string().max(FIELD_MAX_CHARS).describe("What goes in the cell, in the words the person gave or a record you read holds; an empty string empties it."),
    }),
    // The value is what the buyer reads. The card shows Ask's wording beside its source, and the person may change it before pressing.
    person: [],
    wording: [{ name: "value", label: "Value", kind: "words" }],
    changeable: "You can change this on the answer.",
    // Setting it again replaces the value.
    back: { act: "answer_field_set" },
    preview: (i, { db }) => fieldSetPreview(db, i),
    refresh,
    run: (i, { db, principal }) => setAnswerField(db, principal, i),
  }),

  answer_field_off: defineAction({
    name: "answer_field_off",
    title: "Take a cell off a row",
    describe: "Takes one of a question's other cells off its row in the buyer's spreadsheet, so nothing is written in it; reading the file again leaves it off.",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: z.object({ rfp_id, requirement_id, cell }),
    preview: (i, { db }) => fieldOffPreview(db, i),
    refresh,
    run: (i, { db, principal }) => takeFieldOff(db, principal, i),
  }),

  /** The page's Undo on Take off's toast; Ask's Undo this turn reverses the row's edit itself. */
  answer_field_off_undo: defineAction({
    name: "answer_field_off_undo",
    title: "Undo taking a cell off a row",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id, batch: z.string().min(1) }),
    refresh,
    run: (i, { db, principal }) => putFieldBack(db, principal, i),
  }),
};
