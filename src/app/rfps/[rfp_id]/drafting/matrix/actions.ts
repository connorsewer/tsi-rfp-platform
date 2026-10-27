"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-298. The compliance matrix's acts, defined once in `lib/export/matrix-actions.ts`. Comply and a
 * link are a person's word; approving notes is a line act, with no Ask way by design.
 */
export const switchMatrixAction = serverAction("matrix_switch", (rfp_id: string, on: boolean, after_requirement_id?: string | null) => ({ rfp_id, on, ...(after_requirement_id !== undefined ? { after_requirement_id } : {}) }));

export const printMatrixRowAction = serverAction("matrix_print", (rfp_id: string, requirement_id: string, print: boolean) => ({ rfp_id, requirement_id, print }));

export const complyMatrixRowAction = serverAction("matrix_comply", (rfp_id: string, requirement_id: string, comply: "yes" | "exception" | null) => ({ rfp_id, requirement_id, comply }));

export const linkMatrixRowAction = serverAction("matrix_link", (rfp_id: string, requirement_id: string, answered_by: string) => ({ rfp_id, requirement_id, answered_by }));

export const unlinkMatrixRowAction = serverAction("matrix_unlink", (rfp_id: string, link_id: string) => ({ rfp_id, link_id }));

export const draftMatrixNotesAction = serverAction("matrix_notes_draft", (rfp_id: string) => ({ rfp_id }));

export const editMatrixNoteAction = serverAction("matrix_note_edit", (rfp_id: string, requirement_id: string, note_text: string, open?: number) => ({ rfp_id, requirement_id, note_text, ...(open ? { open } : {}) }));

export const approveMatrixNoteAction = serverAction("matrix_note_approve", (rfp_id: string, requirement_id: string, version: number) => ({ rfp_id, requirement_id, version }));
