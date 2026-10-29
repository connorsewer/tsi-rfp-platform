import { DataFixView } from "@/components/insights/data-fix-view";
import { InsightsExport } from "@/components/insights/export";
import { InsightsFreshness } from "@/components/insights/freshness";
import { KeptTables } from "@/components/insights/kept-tables";
import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { TeamView } from "@/components/insights/team-view";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { INSIGHTS_VIEWS as VIEWS } from "@/components/insights/views";
import { askBlocksOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { dataToFix } from "@/lib/insights/data-fix";
import { noResultCount } from "@/lib/insights/no-result";
import { crmSyncedAt } from "@/lib/insights/freshness";
import { myTables } from "@/lib/insights/kept";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { signInOn } from "@/lib/shell/actor";
import { currentMe } from "@/lib/shell/me";
import { seesSuperAdminEdits } from "@/lib/shell/me";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Insights · Signet" };
export const dynamic = "force-dynamic";

type ViewKey = (typeof VIEWS)[number]["key"];

/**
 * Insights: four read-only views over the records the app already keeps (the fourth, Data to fix, lists what
 * makes the others wrong), and, while Ask's tables
 * are on, Mine: the tables the person added from Ask, filled again for them (D-191).
 */
export default async function InsightsPage({ searchParams }: PageProps<"/insights">) {
  await showViewerTimes();
  const raw = (await searchParams).view;
  const views = VIEWS.filter((v) => v.key !== "mine" || (signInOn() && askBlocksOn()));
  const view = views.find((v) => v.key === raw) ?? views[0];
  const db = getDb();
  // One facts line under the title (rule 1): when the numbers were read and when the CRM last synced (D-326).
  // The live count is the first tile's and the rail's (P-8).
  const meta = <InsightsFreshness readAt={new Date().toISOString()} crmAt={crmSyncedAt(db)} />;
  const leadership = view.key === "leadership" ? leadershipInsights(db) : null;
  return (
    // Dashboards use the room a wide screen has, up to 96rem, instead of stopping at 64rem.
    // The view tabs are in the top bar; the heading names the view.
    <PageFrame width="full" className="gap-8">
      {/* Rule 20: the heading names the tab; "Insights" is the top-bar crumb. */}
      <PageHeader title={view.label} meta={meta} secondary={view.key !== "mine" ? <InsightsExport view={view.key} viewLabel={view.label} /> : undefined} />
      {view.key === "mine" ? <Mine db={db} /> : view.key === "fix" ? <Fix db={db} /> : render(view.key, db, leadership)}
    </PageFrame>
  );
}

function render(key: ViewKey, db: ReturnType<typeof getDb>, leadership: ReturnType<typeof leadershipInsights> | null) {
  switch (key) {
    case "library":
      return <LibraryView data={libraryInsights(db)} progress={libraryReviewProgress(db)} />;
    case "team":
      return <TeamView data={teamInsights(db)} />;
    default:
      return <LeadershipView data={leadership ?? leadershipInsights(db)} noResult={noResultCount(db)} />;
  }
}

/** D-326: what to fix, with the acts the person can do. */
async function Fix({ db }: { db: ReturnType<typeof getDb> }) {
  const [writer, superAdmin] = await Promise.all([seesWriterEdits(), seesSuperAdminEdits()]);
  return <DataFixView data={dataToFix(db)} can={{ writer, superAdmin }} />;
}

/** D-191: the person's own tables, each filled now as they would read its page. */
async function Mine({ db }: { db: ReturnType<typeof getDb> }) {
  const me = await currentMe();
  if (!me) return null;
  const tables = await myTables(db, { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "button", correlation_id: `insights-tables.${me.actorId}` });
  return <KeptTables tables={tables} />;
}
