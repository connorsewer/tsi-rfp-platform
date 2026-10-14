import { KeptTables } from "@/components/insights/kept-tables";
import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { TeamView } from "@/components/insights/team-view";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { INSIGHTS_VIEWS as VIEWS } from "@/components/insights/views";
import { askBlocksOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { myTables } from "@/lib/insights/kept";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { signInOn } from "@/lib/shell/actor";
import { currentMe } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Insights · TSI RFX" };
export const dynamic = "force-dynamic";

type ViewKey = (typeof VIEWS)[number]["key"];

/**
 * Insights: three read-only views over the records the app already keeps, and, while Ask's tables
 * are on, Mine: the tables the person added from Ask, filled again for them (D-191).
 */
export default async function InsightsPage({ searchParams }: PageProps<"/insights">) {
  await showViewerTimes();
  const raw = (await searchParams).view;
  const views = VIEWS.filter((v) => v.key !== "mine" || (signInOn() && askBlocksOn()));
  const view = views.find((v) => v.key === raw) ?? views[0];
  const db = getDb();
  return (
    // IN-13: dashboards use the room a wide screen has, up to 96rem, instead of stopping at 64rem.
    // IN-11: the view tabs are in the top bar; the heading names the view.
    <PageFrame width="full" className="max-w-[96rem] gap-8">
      {/* Rule 20 (change 20): the heading names the tab; "Insights" is the top-bar crumb. */}
      <PageHeader title={view.label} />
      {view.key === "mine" ? <Mine db={db} /> : render(view.key, db)}
    </PageFrame>
  );
}

function render(key: ViewKey, db: ReturnType<typeof getDb>) {
  switch (key) {
    case "library":
      return <LibraryView data={libraryInsights(db)} />;
    case "team":
      return <TeamView data={teamInsights(db)} />;
    default:
      return <LeadershipView data={leadershipInsights(db)} />;
  }
}

/** D-191: the person's own tables, each filled now as they would read its page. */
async function Mine({ db }: { db: ReturnType<typeof getDb> }) {
  const me = await currentMe();
  if (!me) return null;
  const tables = await myTables(db, { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "button", correlation_id: `insights-tables.${me.actorId}` });
  return <KeptTables tables={tables} />;
}
