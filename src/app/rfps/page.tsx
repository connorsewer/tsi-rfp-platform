import { PortfolioView } from "@/components/rfp/portfolio/portfolio-view";
import { HealthLine } from "@/components/rfp/portfolio/health-line";
import { WinRateLine } from "@/components/rfp/portfolio/win-rate-line";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { libraryHealth } from "@/lib/library/load";
import { winRate } from "@/lib/outcomes/outcomes";
import { portfolioRows } from "@/lib/rfp/portfolio";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";

export const metadata = { title: "RFPs · TSI RFX" };
export const dynamic = "force-dynamic";

/** docs/ui/pages/rfps-portfolio.md (WO-UI-22). Every RFP in priority order; leadership lands here. */
export default function RfpsPage() {
  const db = getDb();
  const now = new Date();
  const rows = portfolioRows(db, now);
  const roster = db.select({ person_id: people.person_id, name: people.name }).from(people).orderBy(people.name).all();
  return <PortfolioView rows={rows} roster={roster} actorId={DEMO_ACTOR_ID} nowIso={now.toISOString()} health={
        <>
          <HealthLine health={libraryHealth(db, now)} />
          <WinRateLine result={winRate(db)} />
        </>
      } />;
}
