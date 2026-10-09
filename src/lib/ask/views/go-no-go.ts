import { eq } from "drizzle-orm";
import { rfp_opportunities } from "@/lib/domain/schema";
import { canMakeGoNoGo } from "@/lib/decide/go-no-go";
import { outsideIn } from "@/lib/go-no-go/outside";
import { latestGoNoGo } from "@/lib/go-no-go/store";
import { actorName } from "@/lib/shell/people";
import { defineView } from "../view";

/**
 * Triage › Decision › Go/no-go summary: the newest frozen version, read back from its event and
 * never rebuilt, so Ask reads what was made and shared. The buyer's and the CRM's words in it come
 * back marked (`outsideIn`). Before the first version it says whether one can be made.
 */
export const goNoGoView = defineView({
  route: "/rfps/[rfp_id]/decision/summary",
  title: "Go/no-go summary",
  read: ({ db, params }) => {
    const rfp = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, params.rfp_id)).get();
    if (!rfp) return null;
    const latest = latestGoNoGo(db, params.rfp_id);
    if (!latest) return { made: false, can_make: canMakeGoNoGo(db, params.rfp_id), opens: "once the decision package is made or a decision is recorded" };
    return {
      made: true,
      version: { sequence: latest.sequence, made_at: latest.made_at, made_by: actorName(latest.made_by) },
      summary: outsideIn(latest.summary),
    };
  },
});
