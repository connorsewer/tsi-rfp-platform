"use server";

import { serverAction } from "@/lib/actions/server";

/**
 * D-204: comments on an answer's words, from the Document's margin and Answers. Each act is defined
 * once in `lib/comments/comment-actions.ts`; these keep the arguments the buttons hand over. Add,
 * reply, resolve, reopen and withdraw are held for Undo on the page (D-100).
 */

export const addCommentAction = serverAction(
  "comment_add",
  (rfp_id: string, requirement_id: string, response_item_id: string | null, quote: string | null, body: string, for_person_id: string | null = null) => ({
    rfp_id,
    requirement_id,
    response_item_id,
    quote,
    body,
    for_person_id,
  }),
);

export const replyCommentAction = serverAction("comment_reply", (rfp_id: string, thread_id: string, body: string) => ({ rfp_id, thread_id, body }));

export const editCommentAction = serverAction("comment_edit", (rfp_id: string, comment_id: string, body: string) => ({ rfp_id, comment_id, body }));

export const resolveCommentAction = serverAction("comment_resolve", (rfp_id: string, thread_id: string) => ({ rfp_id, thread_id }));

export const reopenCommentAction = serverAction("comment_reopen", (rfp_id: string, thread_id: string) => ({ rfp_id, thread_id }));

export const withdrawCommentAction = serverAction("comment_withdraw", (rfp_id: string, comment_id: string) => ({ rfp_id, comment_id }));
