import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { extracted_fields } from "@/lib/domain/schema";
import { confirmField } from "./confirm";

/**
 * Fields, defined once (WO-ask step 2, slice C). A person vouching for the value the reader found,
 * or typing the right one, is the point of the step, so it is a confirm act with no tool: Ask names
 * the Fields page.
 */
type Said = { ok: boolean; message: string };

export const FIELD_ACTIONS = {
  extracted_field_confirm: defineAction({
    name: "extracted_field_confirm",
    title: "Confirm an extracted field",
    describe: "Records a person's value for a field the reader extracted from the RFP, writing it to the RFP when the field has a column.",
    class: "confirm",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id: z.string().min(1),
      extracted_field_id: z.string().min(1),
      human_value: z.string().trim().min(1, { error: "Enter the value you are confirming." }),
    }),
    rfp: (i) => i.rfp_id,
    run: (i, { db, principal }): Said => {
      // The closed check reads the RFP the input names, so the field has to be that RFP's.
      const row = db.select({ rfp_id: extracted_fields.rfp_id }).from(extracted_fields).where(eq(extracted_fields.extracted_field_id, i.extracted_field_id)).get();
      if (!row || row.rfp_id !== i.rfp_id) return { ok: false, message: "That extracted field is gone." };
      const r = confirmField(db, { extracted_field_id: i.extracted_field_id, human_value: i.human_value, confirmed_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error ?? "Could not confirm that field." };
      return { ok: true, message: r.applied_column ? `Confirmed. ${r.field_name} was written to the RFP.` : "Confirmed." };
    },
  }),
};
