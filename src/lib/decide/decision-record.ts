import type { AiGateway } from "@/lib/ai-gateway/contracts";
import type { Db } from "@/lib/domain/db";
import { lossText, lossThemes, themesOfLoss, winningMaterial } from "@/lib/outcomes/lessons";
import { readLossThemes } from "@/lib/outcomes/loss-judge";
import { trackRecord } from "@/lib/outcomes/outcomes";
import { contractTerms } from "@/lib/write/contract-positions";
import { lastBid } from "@/lib/write/last-time";

/** Stored loss themes only, so opening the page spends nothing. */
const storedOnly: Pick<AiGateway, "judge"> = {
  judge: async () => {
    throw new Error("The decision page reads stored loss themes only.");
  },
};

export async function decisionRecord(db: Db, rfp_id: string) {
  // D-109: themes read every similar loss, not only the lines listed.
  const all = trackRecord(db, rfp_id, Infinity);
  const record = { ...all, lines: all.lines.slice(0, 6) };
  const losses = all.lines.filter((l) => l.final_outcome === "lost");
  // D-040
  const jev = await readLossThemes(db, storedOnly, losses.map(lossText), { rfp_id, correlation_id: `loss-themes-${rfp_id}`, read_new: false });
  const lessons = { lost: losses.length, themes: lossThemes(all, jev), material: winningMaterial(db, rfp_id) };
  const themesByBid = Object.fromEntries(record.lines.filter((l) => l.final_outcome === "lost").map((l) => [l.rfp_id, themesOfLoss(l, jev)]));
  return { record, lessons, themesByBid, terms: contractTerms(db, rfp_id), last: lastBid(db, rfp_id) };
}
