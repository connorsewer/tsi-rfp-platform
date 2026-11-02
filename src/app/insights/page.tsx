import { ChartColumn } from "lucide-react";
import { DataFixView } from "@/components/insights/data-fix-view";
import { InsightsFilterRow } from "@/components/insights/filter-row";
import { InsightsExport } from "@/components/insights/export";
import { InsightsFreshness } from "@/components/insights/freshness";
import { KeptTables } from "@/components/insights/kept-tables";
import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { TeamView } from "@/components/insights/team-view";
import { EmptyState } from "@/components/tsi/empty-state";
import { TextLink } from "@/components/tsi/text-link";
import { PageFrame, PageHeader } from "@/components/tsi/page-header";
import { INSIGHTS_VIEWS as VIEWS } from "@/components/insights/views";
import { askBlocksOn } from "@/lib/ask/flag";
import { PLACE_HUE } from "@/lib/design/identity";
import { getDb } from "@/lib/domain/db";
import { dataToFix } from "@/lib/insights/data-fix";
import { crmSyncedAt } from "@/lib/insights/freshness";
import { filterChoices, filterNotes, filterQuery, filterWords, isFiltered, parseFilter, quarterTip, type InsightsFilter } from "@/lib/insights/filter";
import { insightsPanel } from "@/lib/insights/panel";
import { InsightsPanel } from "@/components/insights/panel";
import type { Opener } from "@/components/insights/parts";
import { myTables } from "@/lib/insights/kept";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { signInOn } from "@/lib/shell/actor";
import { currentMe, me, myActs } from "@/lib/shell/me";
import { ownRfpIds } from "@/lib/rfp/mine";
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
  const search = await searchParams;
  const raw = search.view;
  const views = VIEWS.filter((v) => v.key !== "mine" || (signInOn() && askBlocksOn()));
  const view = views.find((v) => v.key === raw) ?? views[0];
  const db = getDb();
  // D-327: Leadership and Team read the filter row's choices from the URL; anything unknown reads as no filter.
  const filter = parseFilter(search, view.key);
  const now = new Date();
  // One facts line under the title (rule 1): when the numbers were read and when the CRM last synced (D-326).
  // The live count is the first tile's and the rail's (P-8).
  const meta = <InsightsFreshness readAt={now.toISOString()} crmAt={crmSyncedAt(db)} />;
  const leadership = view.key === "leadership" ? leadershipInsights(db, now, filter) : null;
  const team = view.key === "team" ? teamInsights(db, now, filter) : null;
  // D-355: the person's own RFPs, so a late one is blue in the due table as in the header and the rail.
  const own = view.key === "leadership" ? await me().then(async (m) => ownRfpIds(db, [m.personId, m.actorId], await myActs())) : new Set<string>();
  const scoped = leadership ?? team;
  // D-327 part c: `?open=` names the bar whose panel is open; the panel reads the same rollup and filter.
  const base = filterQuery(view.key, filter);
  const openKey = typeof search.open === "string" ? search.open : null;
  const panel = scoped && !scoped.none_match ? insightsPanel(db, now, view.key, filter, openKey) : null;
  const open: Opener = { base, open: panel ? openKey : null };
  return (
    // Dashboards use the room a wide screen has, up to 96rem, instead of stopping at 64rem.
    // The view tabs are in the top bar; the heading names the view.
    <PageFrame width="full" className="gap-8">
      {/* Rule 20: the heading names the tab; "Insights" is the top-bar crumb. */}
      <PageHeader title={view.label} meta={meta} secondary={view.key !== "mine" ? <InsightsExport view={view.key} viewLabel={view.label} filterWords={filterWords(db, filter)} /> : undefined} />
      {scoped && (
        <InsightsFilterRow
          view={view.key}
          value={{ period: filter.period === "all" ? null : filter.period, company: filter.company, writer: filter.writer }}
          choices={filterChoices(db, view.key, filter, now)}
          quarterTip={quarterTip(now)}
          showing={`Showing: ${filterWords(db, filter)}`}
          notes={filterNotes(filter, { no_company: scoped.no_company, no_writer: team?.no_writer, unlinked: team?.unlinked })}
          filtered={isFiltered(filter)}
        />
      )}
      {scoped && !scoped.none_match && <p className="-mt-4 text-meta text-muted-foreground">Press a row to list its RFPs.</p>}
      {view.key === "fix" && <p className="-mt-4 text-meta text-muted-foreground">This list is not filtered: every record to fix is shown.</p>}
      {scoped?.none_match ? (
        <NoMatch view={view.key} />
      ) : view.key === "mine" ? (
        <Mine db={db} />
      ) : view.key === "fix" ? (
        <Fix db={db} />
      ) : (
        render(view.key, db, leadership, team, filter, open, own)
      )}
      {panel && <InsightsPanel key={panel.key} panel={panel} closeHref={`/insights?${base}`} clearHref={isFiltered(filter) ? `/insights?view=${view.key}&open=${encodeURIComponent(panel.key)}` : null} />}
    </PageFrame>
  );
}

/** Design MUST 6: a filter nothing matches says so, with the way back, never a page of zeros. */
function NoMatch({ view }: { view: string }) {
  return <EmptyState icon={ChartColumn} hue={PLACE_HUE.insights} title="No RFPs match these filters." action={<TextLink href={`/insights?view=${view}`}>Clear filters</TextLink>} />;
}

function render(key: ViewKey, db: ReturnType<typeof getDb>, leadership: ReturnType<typeof leadershipInsights> | null, team: ReturnType<typeof teamInsights> | null, filter: InsightsFilter, open: Opener, own: Set<string>) {
  switch (key) {
    case "library":
      return <LibraryView data={libraryInsights(db)} progress={libraryReviewProgress(db)} />;
    case "team":
      return <TeamView data={team ?? teamInsights(db, new Date(), filter)} period={filter.period} open={open} />;
    default: {
      const d = leadership ?? leadershipInsights(db, new Date(), filter);
      return <LeadershipView data={d} noResult={d.no_result} period={filter.period} open={open} own={own} />;
    }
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
