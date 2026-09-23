import Link from "next/link";
import { LeadershipView } from "@/components/insights/leadership-view";
import { LibraryView } from "@/components/insights/library-view";
import { TeamView } from "@/components/insights/team-view";
import { PageHeader } from "@/components/rfp/page-header";
import { getDb } from "@/lib/domain/db";
import { leadershipInsights } from "@/lib/insights/leadership";
import { libraryInsights } from "@/lib/insights/library";
import { teamInsights } from "@/lib/insights/team";
import { cn } from "@/lib/utils";

export const metadata = { title: "Insights · TSI RFX" };
export const dynamic = "force-dynamic";

const VIEWS = [
  { key: "leadership", label: "Leadership", lede: "Where the open RFPs stand, what's due next and how bids turn out, from the records the app keeps." },
  { key: "library", label: "Library", lede: "How much of the library can be used as is, what comes due for review and which answers do the work." },
  { key: "team", label: "Team", lede: "What is waiting on each function and how quickly SMEs answer." },
] as const;

type ViewKey = (typeof VIEWS)[number]["key"];

/** Insights: three read-only views over the records the app already keeps. */
export default async function InsightsPage({ searchParams }: PageProps<"/insights">) {
  const raw = (await searchParams).view;
  const view = VIEWS.find((v) => v.key === raw) ?? VIEWS[0];
  const db = getDb();
  return (
    <>
      <PageHeader title="Insights" lede={view.lede} />
      <nav aria-label="Views" className="mb-4 flex max-w-6xl gap-1 overflow-x-auto border-b border-border">
        {VIEWS.map((v) => {
          const on = v.key === view.key;
          return (
            <Link
              key={v.key}
              href={v.key === "leadership" ? "/insights" : `/insights?view=${v.key}`}
              aria-current={on ? "page" : undefined}
              className={cn(
                "-mb-px flex h-8 shrink-0 items-center border-b-2 px-2.5 text-[13px] whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:outline-focus",
                on ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {v.label}
            </Link>
          );
        })}
      </nav>
      {render(view.key, db)}
    </>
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
