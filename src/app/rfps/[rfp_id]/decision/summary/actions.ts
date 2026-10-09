"use server";

import { serverAction } from "@/lib/actions/server";

/** Freezes a new version of the go/no-go summary. Defined in `lib/go-no-go/actions.ts`. */
export const makeGoNoGoAct = serverAction("go_no_go_make", (rfp_id: string) => ({ rfp_id }));

/** Shares one version with one person by a read-only link, returned once. */
export const shareGoNoGoAct = serverAction("go_no_go_link", (rfp_id: string, input: { person_id: string; sequence?: number }) => ({ rfp_id, person_id: input.person_id, sequence: input.sequence }));

/** Withdraws one summary link. */
export const unshareGoNoGoAct = serverAction("go_no_go_unlink", (rfp_id: string, review_id: string) => ({ rfp_id, review_id }));

/** D-179. Adds the summary to the CRM as a note, after the person read it and pressed. */
export const noteGoNoGoAct = serverAction("go_no_go_note", (rfp_id: string, input: { deal: boolean; sequence?: number }) => ({ rfp_id, deal: input.deal === true, sequence: input.sequence }));
