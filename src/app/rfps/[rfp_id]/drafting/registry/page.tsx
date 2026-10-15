import { FactsRegistryView } from "@/components/write/facts-registry";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { factProposals } from "@/lib/facts/proposals";
import { factStewardship } from "@/lib/facts/stewardship";
import { factValues, openFactRequests } from "@/lib/facts/fact-home";
import { FactAsks } from "@/components/write/fact-asks";
import { shownMe } from "@/lib/shell/me";
import { factUsage, proofOf, registryOverlayView } from "@/lib/governance/registry";
import { disagreeingAnswers, factLinkCounts, maybeRefreshFactLinks } from "@/lib/library/fact-links";
import { peopleWhoLeft } from "@/lib/people/directory";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Facts registry · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/write-registry.md (WO-UI-25). Write › Facts registry, under /drafting until
 * the Wave 2 route move (WO-UI-21). D-101: each fact has an owner and a date it was last said
 * to hold, and the library proposes the facts it states that the registry doesn't hold yet.
 */
export default async function FactsRegistryPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/registry">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const used = factUsage(db, rfp_id);
  // D-085: which library answers state each fact. The links follow edits here, without a model call.
  maybeRefreshFactLinks(db);
  const library = factLinkCounts(db);
  const disagreeing = disagreeingAnswers(db);
  const steward = factStewardship(db);
  const rows = registryOverlayView(db).map((r) => ({ ...r, proof: proofOf(r), used: used.get(r.fact_id) ?? [], library: library.get(r.fact_id), disagreeing: disagreeing.get(r.fact_id), steward: steward.get(r.fact_id)! }));
  const left = peopleWhoLeft(db);
  const roster = db.select({ person_id: people.person_id, name: people.name }).from(people).orderBy(people.name).all().filter((p) => !left.has(p.person_id));
  return <FactsRegistryView rfpId={rfp_id} rows={rows} proposals={factProposals(db)} people={roster} asks={<FactAsks key="asks" canAdd={(await shownMe()).role === "super_admin"} requests={openFactRequests(db)} values={factValues(db, rfp_id)} />} />;
}
