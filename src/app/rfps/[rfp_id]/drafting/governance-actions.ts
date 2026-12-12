"use server";

import { eq } from "drizzle-orm";
import { serverAction } from "@/lib/actions/server";
import { getDb } from "@/lib/domain/db";
import { response_items } from "@/lib/domain/schema";

/** The question and version a page's version id names, as the definition takes them. */
function versionAt(response_item_id: string) {
  const row = getDb().select({ requirement_id: response_items.requirement_id, version: response_items.version }).from(response_items).where(eq(response_items.response_item_id, response_item_id)).get();
  return { requirement_id: row?.requirement_id ?? "", version: row?.version ?? null };
}

export const runGovernanceChecks = serverAction("answer_run_checks", (rfp_id: string, response_item_id: string) => ({ rfp_id, ...versionAt(response_item_id) }));
