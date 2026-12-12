import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { hiddenRfp } from "@/lib/shell/missing";
import type { ActionRefusal } from "./refusal";
import { closedRefusal, refusal } from "./refusals";

/**
 * The one check before anything changes on an RFP, for a registered act (`checkAction`) and for every write that is
 * not one (a file a person drops on the page, an edited copy back from Word or Excel). D-132: an RFP no row has and
 * someone else's practice RFP are refused alike. D-181, D-612: a closed RFP takes no more work unless the write says
 * it may (`closedOk`); a writer reopens it first.
 */
export function rfpRefusal(db: Db, rfp_id: string, actor_id: string | null, opts: { closedOk?: boolean } = {}): ActionRefusal | null {
  const rfp = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp || hiddenRfp(db, rfp_id, actor_id)) return refusal("act_rfp_missing");
  if (!opts.closedOk && isClosed(rfp.s)) return closedRefusal(rfp.s);
  return null;
}
