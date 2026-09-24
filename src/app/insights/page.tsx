import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { TeamView } from "@/components/insights/team-view";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { SubNav } from "@/components/tsi/sub-nav";
import { getDb } from "@/lib/domain/db";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";

export const metadata = { title: "Insights · TSI RFX" };
export const dynamic = "force-dynamic";

const VIEWS = [
  { key: "leadership", label: "Leadership" },
  { key: "library", label: "Library" },
  { key: "team", label: "Team" },
] as const;

type ViewKey = (typeof VIEWS)[number]["key"];

/** Insights: three read-only views over the records the app already keeps. */
export default async function InsightsPage({ searchParams }: PageProps<"/insights">) {
  const raw = (await searchParams).view;
  const view = VIEWS.find((v) => v.key === raw) ?? VIEWS[0];
  const db = getDb();
  return (
    <PageFrame width="wide" className="gap-8">
      <PageHeader
        title="Insights"
        nav={<SubNav label="Views" items={VIEWS.map((v) => ({ href: v.key === "leadership" ? "/insights" : `/insights?view=${v.key}`, label: v.label, active: v.key === view.key }))} />}
      />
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
