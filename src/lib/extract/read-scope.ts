/**
 * Reading rules (Lite gap review item 2, R1). A file typed `terms` (contract terms and conditions) holds a
 * few things TSI must act on among many clauses it only agrees to. After both reads, each row Signet alone
 * read in such a file gets one of three places:
 *
 * - `keep`: a question, an instruction, or a row with a gate. It stays on the list as read.
 * - `review`: a duty on the bidder in contract words ("Contractor shall carry $5M cyber insurance"). It stays
 *   on the list, in "Contract terms to review". It counts as unsure only while its D-208 mark waits for a person.
 * - `set_aside`: a clause, a definition or other contract text TSI does not answer. It leaves the list with
 *   the reason `terms_scope`. Anyone can put a row back from Left off the list; the whole file comes back
 *   when its type changes away from terms.
 *
 * Pure: no db. The act that applies it and the count that reads it both call `termsPlace`, so the rule lives
 * in one place. A row a person worked on, and a row with a gate, always keep their place.
 */

import type { FileListState } from "./list-confirm";
import { obligationPhrase } from "./obligation";

/** The reason code a set-aside row's event carries; its words come from `SET_ASIDE_WORDS`. */
export const TERMS_SCOPE = "terms_scope";

export const SET_ASIDE_WORDS: Record<typeof TERMS_SCOPE, string> = {
  terms_scope: "Contract text, set aside by Signet",
};

export type TermsPlace = "keep" | "review" | "set_aside";

export interface ScopeRow {
  kind: string;
  /** The other read's kind where the reads differ, or a mark for a person (D-208); null when they agree. */
  second_read_kind: string | null;
  requirement_text: string;
}

/** Kinds TSI does not answer. A heading is left as it is: it has no words of its own to act on. */
const NOT_ANSWERED = new Set(["boilerplate", "furniture", "lead_in"]);

export function termsPlace(row: ScopeRow, ctx: { gated: boolean; personWorked: boolean }): TermsPlace {
  if (ctx.gated || ctx.personWorked) return "keep";
  if (!NOT_ANSWERED.has(row.kind)) return "keep";
  // Either read called it a question: it stays, as a question is never lost to a rule.
  if (row.second_read_kind === "question") return "keep";
  // One test for a duty on the bidder, the one D-208 marks rows with (obligation.ts).
  if (obligationPhrase(row.requirement_text)) return "review";
  return "set_aside";
}

/**
 * The rows of one file Signet is unsure of: the two reads differ on whether it is a question, or a mark asks a
 * person to confirm its kind (`to_confirm`), or scanned words nobody checked (`text_open`). Start, Plan and any
 * other page read this, so "unsure" means one thing everywhere.
 */
export function unsureOf(state: Pick<FileListState, "to_confirm" | "text_open">): number {
  return state.to_confirm + state.text_open;
}
