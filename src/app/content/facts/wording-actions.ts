"use server";

import { serverAction } from "@/lib/actions/server";

/** D-379. The Fix wording sheet's two buttons on Library › Facts, defined once in `lib/facts/registry-actions.ts`. */
export const applyFactWordingAct = serverAction("fact_wording_apply", (input: { content_item_ids: string[]; reason: string }) => ({ content_item_ids: input.content_item_ids, reason: input.reason.trim() || null }));
export const undoFactWordingAct = serverAction("fact_wording_undo", (batch_id: string) => ({ batch_id }));
