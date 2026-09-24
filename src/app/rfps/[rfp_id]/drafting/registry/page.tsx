import { FactsRegistryView } from "@/components/write/facts-registry";
import { getDb } from "@/lib/domain/db";
import { factUsage, proofOf, registryOverlayView } from "@/lib/governance/registry";
import { factLinkCounts, maybeRefreshFactLinks } from "@/lib/library/fact-links";

export const metadata = { title: "Facts registry · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/write-registry.md (WO-UI-25). Write › Facts registry, under /drafting until
 * the Wave 2 route move (WO-UI-21). Read-only by design (AGENTS.md rule 9).
 */
export default async function FactsRegistryPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/registry">) {
  const { rfp_id } = await params;
  const db = getDb();
  const used = factUsage(db, rfp_id);
  // D-084: which library answers state each fact. The links follow edits here, without a model call.
  maybeRefreshFactLinks(db);
  const library = factLinkCounts(db);
  const rows = registryOverlayView(db).map((r) => ({ ...r, proof: proofOf(r), used: used.get(r.fact_id) ?? [], library: library.get(r.fact_id) }));
  return <FactsRegistryView rfpId={rfp_id} rows={rows} />;
}
