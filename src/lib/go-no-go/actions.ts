import { z } from "zod";
import { defineAction } from "@/lib/actions/define";
import { latestPackage } from "@/lib/decide/context";
import { canMakeGoNoGo } from "@/lib/decide/go-no-go";
import { refuse } from "@/lib/actions/refusal";
import { latestGoNoGo, makeGoNoGo } from "./store";

/**
 * The go/no-go summary's acts, defined once (WO-ask step 0a). Making a version is a do act: it
 * reads the app's own records, calls no model and sends nothing. It has no reverse, since a
 * version may already be linked or downloaded, so Ask puts it on a card (D-181's press rule).
 */
type Said = { ok: boolean; message: string; sequence?: number };

const rfp_id = z.string().min(1).describe("The RFP's id.");
const onRfp = (i: { rfp_id: string }) => i.rfp_id;

export const GO_NO_GO_ACTIONS = {
  go_no_go_make: defineAction({
    name: "go_no_go_make",
    title: "Make the go/no-go summary",
    describe: "Freezes a one-page go/no-go summary of the RFP from its decision package, fields, gates, past bids and decision, for a sales or executive reader.",
    class: "do",
    who: "writer",
    undo: "none",
    // A no pursue closes the RFP; its summary is still worth making.
    closedOk: true,
    input: z.object({ rfp_id }),
    rfp: onRfp,
    refresh: (i) => [`/rfps/${i.rfp_id}/decision`],
    lasting: "A new version of the summary is kept beside the earlier ones, and anything already shared keeps showing its own.",
    preview: (i, { db }) => {
      if (!canMakeGoNoGo(db, i.rfp_id)) return refuse("invalid_input", "There's nothing to summarize yet. The summary opens once the decision package is made or a decision is recorded.");
      const pkg = latestPackage(db, i.rfp_id);
      const last = latestGoNoGo(db, i.rfp_id);
      return {
        says: pkg ? `Make the go/no-go summary from decision package version ${pkg.version}` : "Make the go/no-go summary from the decision on record",
        versions: { "triage_decision_packages:latest": pkg?.version ?? 0, "go_no_go:latest": last?.sequence ?? 0 },
      };
    },
    run: (i, { db, principal }): Said => {
      const r = makeGoNoGo(db, { rfp_id: i.rfp_id, actor_id: principal.actor_id, correlation_id: principal.correlation_id });
      if (!r.ok) return r;
      return { ok: true, message: "Summary made. Earlier versions are kept.", sequence: r.version.sequence };
    },
  }),
};
