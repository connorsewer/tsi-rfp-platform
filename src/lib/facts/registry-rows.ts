import type { Db } from "@/lib/domain/db";
import { proofOf, registryOverlayView } from "@/lib/governance/registry";
import { disagreeingAnswers, factLinkCounts } from "@/lib/library/fact-links";
import type { RegistryRow } from "./registry-list";
import { factStewardship } from "./stewardship";

/** Library › Facts's rows: every registry fact with its proof, its library answers and who keeps it (D-101). Its CSV reads the same (D-534). */
export function libraryFactRows(db: Db, now = Date.now()): RegistryRow[] {
  const library = factLinkCounts(db);
  const disagreeing = disagreeingAnswers(db);
  const steward = factStewardship(db, now);
  return registryOverlayView(db).map((r) => ({ ...r, proof: proofOf(r), used: [], library: library.get(r.fact_id), disagreeing: disagreeing.get(r.fact_id), steward: steward.get(r.fact_id)! }));
}
