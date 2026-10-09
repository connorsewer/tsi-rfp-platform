import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { isClosed } from "@/lib/rfp/lifecycle";
import { me } from "./me";

/**
 * DESIGN.md "Don't render a control for an act the viewer can't take" (design C1). Whether a page
 * shows the controls every writer may use: a writer's and a super admin's, not a viewer's. With
 * sign-in off the demo actor is a super admin, so it is always true there. A read for pages only;
 * every act still asks `writer()` or `acting()`, which refuse a viewer whatever the page showed.
 */
export async function seesWriterEdits(): Promise<boolean> {
  return (await me()).role !== "viewer";
}

/**
 * Design audit B8: a closed RFP is a record. Its pages show no act, whoever reads them, except
 * Debrief, where the outcome is changed. `checkAction`'s closed refusal (lib/actions/define.ts)
 * stays the server's backstop.
 */
export async function seesRfpEdits(db: Db, rfpId: string): Promise<boolean> {
  if (!(await seesWriterEdits())) return false;
  const state = db.select({ s: rfp_opportunities.lifecycle_state }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get()?.s;
  return !isClosed(state);
}
