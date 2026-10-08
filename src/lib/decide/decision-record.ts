import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { lossText, lossThemes, themesOfLoss, winningMaterial } from "@/lib/outcomes/lessons";
import { readLossThemes } from "@/lib/outcomes/loss-judge";
import { trackRecord } from "@/lib/outcomes/outcomes";
import { contractTerms } from "@/lib/write/contract-positions";
import { lastBid } from "@/lib/write/last-time";

/** The page reads stored loss themes only, so opening it spends nothing and needs no judge. */
const storedOnly: Pick<AiGateway, "judge"> = {
  judge: async () => {
    throw new Error("The decision page reads stored loss themes only.");
  },
};

/**
 * The decision page's track record (WO-ask step 0b item 6): similar past bids, what the losses
 * among them were lost on, the material that won, this client's last bid and the contract terms
 * with TSI's past positions. The page renders it, and Ask reads it through the decision's view.
 */
export async function decisionRecord(db: Db, rfp_id: string) {
  // Themes read every similar loss, not only the lines listed. One read of the track record (audit D-06).
  // D-109: this list is also the opportunity radar's read here; the fit line stays on Intake, so Decide says it once.
  const all = trackRecord(db, rfp_id, Infinity);
  const record = { ...all, lines: all.lines.slice(0, 6) };
  const losses = all.lines.filter((l) => l.final_outcome === "lost");
  // D-040: Jev's themes, read when the loss was recorded (readLossOnRecord).
  const jev = await readLossThemes(db, storedOnly, losses.map(lossText), { rfp_id, correlation_id: `loss-themes-${rfp_id}`, read_new: false });
  const lessons = { lost: losses.length, themes: lossThemes(all, jev), material: winningMaterial(db, rfp_id) };
  // AI plan 6.1: each listed loss says what it was lost on, by the same rules as the summary.
  const themesByBid = Object.fromEntries(record.lines.filter((l) => l.final_outcome === "lost").map((l) => [l.rfp_id, themesOfLoss(l, jev)]));
  return { record, lessons, themesByBid, terms: contractTerms(db, rfp_id), last: lastBid(db, rfp_id) };
}
