import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, shipped_answers } from "@/lib/domain/schema";
import { addedBidRow, SHIPPED_NAME } from "./inbox-bids";

/** The name a decided bid had in the list, for a page opened on it after its last answer left (`null` when unknown). */
export function bidName(db: Db, key: string): string | null {
  if (key === "shipped") return SHIPPED_NAME;
  if (key.startsWith("bid:")) return db.select({ n: shipped_answers.buyer }).from(shipped_answers).where(eq(shipped_answers.bid_key, key.slice(4))).get()?.n ?? null;
  return db.select({ n: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, key)).get()?.n ?? null;
}

/** The row a `?bid=` names: an added proposal filed under an RFP (pinned, or matched by buyer and day) is that RFP's row. */
export function bidRow(db: Db, key: string): string {
  if (!key.startsWith("bid:")) return key;
  const bid = key.slice(4);
  const rfp = db.select({ id: shipped_answers.rfp_id }).from(shipped_answers).where(and(eq(shipped_answers.bid_key, bid), isNotNull(shipped_answers.rfp_id))).get()?.id ?? null;
  return addedBidRow(bid, rfp);
}
