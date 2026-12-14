import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities, shipped_answers } from "@/lib/domain/schema";
import { SHIPPED_NAME } from "./inbox-bids";

/** The name a decided bid had in the list, for a page opened on it after its last answer left (`null` when unknown). */
export function bidName(db: Db, key: string): string | null {
  if (key === "shipped") return SHIPPED_NAME;
  if (key.startsWith("bid:")) return db.select({ n: shipped_answers.buyer }).from(shipped_answers).where(eq(shipped_answers.bid_key, key.slice(4))).get()?.n ?? null;
  return db.select({ n: rfp_opportunities.rfp_name }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, key)).get()?.n ?? null;
}
