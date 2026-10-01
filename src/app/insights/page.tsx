import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { TeamView } from "@/components/insights/team-view";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { INSIGHTS_VIEWS as VIEWS } from "@/components/insights/views";
import { getDb } from "@/lib/domain/db";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Insights · TSI RFX" };
export const dynamic = "force-dynamic";

type ViewKey = (typeof VIEWS)[number]["key"];

/** Insights: three read-only views over the records the app already keeps. */
export default async function InsightsPage({ searchParams }: PageProps<"/insights">) {
  await showViewerTimes();
  const raw = (await searchParams).view;
  const view = VIEWS.find((v) => v.key === raw) ?? VIEWS[0];
  const db = getDb();
  return (
    // IN-13: dashboards use the room a wide screen has, up to 96rem, instead of stopping at 64rem.
    // IN-11: the view tabs are in the top bar; the heading names the view.
    <PageFrame width="full" className="max-w-[96rem] gap-8">
      <PageHeader title={view.key === "leadership" ? "Insights" : `${view.label} insights`} />
      {render(view.key, db)}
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
