import type { Db } from "@/lib/domain/db";
import { placeFirm } from "./destinations";
import { settleSplitsWithPlace } from "./place-settle";
import { applyTermsScope } from "./terms-scope";

/**
 * The reading rules (Lite gap review), run once the rows are written and their gates read, by a first read and by
 * Read again alike: R1 sets aside contract text in a terms file (a gated row stays), then R2a settles a split row with a
 * place to answer in as a question, then S2 sets where each answer goes when the reason is firm (after R2a, as a question
 * it settled can now carry a place). No model call. Each writes its own events under the read's correlation id.
 */
export function applyReadingRules(db: Db, input: { rfp_id: string; correlation_id: string }): { set_aside: number; settled: number; placed: number } {
  const { set_aside } = applyTermsScope(db, input);
  const { settled } = settleSplitsWithPlace(db, input);
  const { placed } = placeFirm(db, input);
  return { set_aside, settled, placed };
}
