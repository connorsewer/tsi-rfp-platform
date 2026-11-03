import { PortfolioView } from "@/components/rfp/portfolio/portfolio-view";
import { LeadershipFacts } from "@/components/rfp/portfolio/leadership-facts";
import { getDb } from "@/lib/domain/db";
import { pickerRoster } from "@/lib/people/directory";
import { winRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { me, myActs, seesSuperAdminEdits } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "RFPs · Signet" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/rfps-portfolio.md (WO-UI-22). Every RFP in priority order; leadership lands here. */
export default async function RfpsPage() {
  await showViewerTimes();
  const signed = await me();
  const db = getDb();
  const now = new Date();
  const rows = portfolioRows(db, now, await myActs(), [signed.personId, signed.actorId]);
  const roster = pickerRoster(db);
  return (
    <PortfolioView
      rows={rows}
      roster={roster}
      actorId={signed.actorId}
      nowIso={now.toISOString()}
      facts={<LeadershipFacts outcomes={winRate(db)} />}
      canWrite={signed.role !== "viewer"}
      canAddPeople={await seesSuperAdminEdits()}
    />
  );
}
