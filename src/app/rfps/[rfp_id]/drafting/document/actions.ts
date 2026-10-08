"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * The Document's section hand-off. Each act is defined once in `lib/write/section-actions.ts`
 * (WO-ask step 0a); these keep the arguments the buttons hand over.
 */

/** Writer view W1: "Mark 3.3 ready". Held for Undo on the page. */
export const markSectionReadyAction = serverAction("section_mark_ready", (rfp_id: string, section_id: string) => ({ rfp_id, section_id }));

/** Back to the writer, with what to change. */
export const reopenSectionAction = serverAction("section_reopen", (rfp_id: string, section_id: string, reason?: string) => ({ rfp_id, section_id, reason }));
