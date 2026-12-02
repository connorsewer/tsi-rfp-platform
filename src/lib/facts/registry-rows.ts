import type { Db } from "@/lib/domain/db";
import { factsInForce, proofOf } from "@/lib/governance/registry";
import { disagreeingAnswers, factLinkCounts } from "@/lib/library/fact-links";
import type { RegistryRow } from "./registry-list";
import { factStewardship } from "./stewardship";
import { certificationsShown } from "./certification";

/** Library › Facts's rows: every registry fact with its proof, its library answers and who keeps it (D-101). Its CSV reads the same (D-534). */
export function libraryFactRows(db: Db, now = Date.now()): RegistryRow[] {
  const library = factLinkCounts(db);
  const disagreeing = disagreeingAnswers(db);
  const steward = factStewardship(db, now);
  const certs = certificationsShown(db);
  return factsInForce(db).map((r) => ({ ...r, proof: proofOf(r), used: [], library: library.get(r.fact_id), disagreeing: disagreeing.get(r.fact_id), steward: steward.get(r.fact_id)!, ...(certs.has(r.fact_id) ? { certification: certs.get(r.fact_id) } : {}) }));
}
