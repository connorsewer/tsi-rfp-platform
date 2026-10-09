import type { Role } from "@/lib/auth/accounts";

/**
 * Oversight L1 on #390: who may take an RFP's words away as a Word file (the working copy, the
 * approved answers, the branded proposal). The Draft page gives them, so its acts' rule holds
 * them: a writer or a super admin (`writer()`, lib/shell/me.ts). A viewer reads every answer on the
 * page. A download is a write too: it records an export, and any export keeps Draft all's drafts
 * from Undo this turn (lib/ask/draft-undo.ts). The routes refuse, Ask's `word_copy` is offered to
 * nobody else, and the pages show the downloads to nobody else.
 */
export const takesWord = (role: Role): boolean => role === "writer" || role === "super_admin";

export const WORD_IS_WRITERS = "A Word copy is for the people who write the answers. You can read every answer on the Draft page.";

/** A Word route's answer to someone `writer()` refused: signed out asks for a sign-in, anyone else reads why. */
export function wordRefused(gate: { code: string; message: string }): Response {
  const signedOut = gate.code === "signed_out";
  return new Response(signedOut ? gate.message : WORD_IS_WRITERS, { status: signedOut ? 401 : 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
