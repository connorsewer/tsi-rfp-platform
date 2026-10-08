import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { CONFIRMATION_TYPE, SUBMISSION_METHOD } from "@/lib/domain/enums";
import { authorizeSubmission, recordReceipt } from "./submission";

/**
 * Submission, on the line (D-181: "authorizing or recording a submission"). Line acts are defined
 * like any other, so the button runs through the same gate and closed check, but Ask gets no tool
 * for them: it prepares everything up to the act and takes the person to the page.
 */
type Said = { ok: boolean; message: string };

const rfp_id = z.string().min(1);
const onRfp = (i: { rfp_id: string }) => i.rfp_id;
// "Mine" counts and the Today queue read the submission, so Today refreshes with the RFP.
const rfpAndToday = (i: { rfp_id: string }) => [`/rfps/${i.rfp_id}`, "/today"];

export const SUBMISSION_ACTIONS = {
  /** submit.md "Authorize the submission". Records who said go, for this exact package. Nothing is sent. */
  submission_authorize: defineAction({
    name: "submission_authorize",
    title: "Authorize the submission",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how this is being submitted." }),
      rationale: z.string().trim().min(1, { error: "Say why this package is ready to go." }),
      conditions: z.array(z.string()),
      package_version: z.string(),
    }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = authorizeSubmission(db, { ...i, package_version: i.package_version || "v1", authorized_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return { ok: true, message: `Submission authorized for package ${r.value.package_version}, checksum ${r.value.package_checksum.slice(0, 12)}. Nothing was sent.` };
    },
  }),

  /** Evidence of a submission a person made elsewhere. Nothing is sent from here. */
  submission_record_receipt: defineAction({
    name: "submission_record_receipt",
    title: "Record the receipt",
    class: "line",
    who: "writer",
    undo: "none",
    input: z.object({
      rfp_id,
      submission_method: z.enum(SUBMISSION_METHOD, { error: "Pick how it was submitted." }),
      confirmation_type: z.enum(CONFIRMATION_TYPE, { error: "Pick what kind of confirmation you have." }),
      confirmation_identifier: z.string(),
      evidence_references: z.array(z.string()),
    }),
    rfp: onRfp,
    refresh: rfpAndToday,
    run: (i, { db, principal }): Said => {
      const r = recordReceipt(db, { ...i, submitted_by: principal.actor_id });
      if (!r.ok) return { ok: false, message: r.error };
      return {
        ok: true,
        message: r.value.confirmation_identifier ? `Receipt recorded: ${r.value.confirmation_identifier}.` : "Receipt recorded. Delivery reads unknown until there's a confirmation number.",
      };
    },
  }),
};
