import { PortfolioView } from "@/components/rfp/portfolio/portfolio-view";
import { LeadershipFacts } from "@/components/rfp/portfolio/leadership-facts";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { winRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { TEAM_QUEUE } from "@/lib/shell/actor";
import { me } from "@/lib/shell/me";
import { requestActs } from "@/lib/shell/state";

export const metadata = { title: "RFPs · TSI RFX" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/rfps-portfolio.md (WO-UI-22). Every RFP in priority order; leadership lands here. */
export default async function RfpsPage() {
  const signed = await me();
  const db = getDb();
  const now = new Date();
  const rows = portfolioRows(db, now, requestActs(TEAM_QUEUE));
  const roster = db.select({ person_id: people.person_id, name: people.name }).from(people).orderBy(people.name).all();
  return (
    <PortfolioView
      rows={rows}
      roster={roster}
      actorId={signed.actorId}
      nowIso={now.toISOString()}
      facts={<LeadershipFacts outcomes={winRate(db)} />}
    />
  );
}
