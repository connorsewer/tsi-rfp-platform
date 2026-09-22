import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { RfpTable, type RfpRow } from "@/components/rfp/rfp-table";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { daysUntil } from "@/components/rfp/dates";
import { prioritize } from "@/lib/shell/prioritize";
import { AddRfpDialog } from "./add-rfp-dialog";

export const metadata = { title: "Command center · TSI RFX platform" };
export const dynamic = "force-dynamic";

const VIEWS = [
  { key: "all", label: "All" },
  { key: "due72", label: "Due within 72 hours" },
  { key: "pre-decision", label: "Pre-decision work" },
  { key: "white-glove", label: "White glove" },
] as const;

type ViewKey = (typeof VIEWS)[number]["key"];

export default async function CommandCenterPage({ searchParams }: PageProps<"/work">) {
  const { view } = await searchParams;
  const active: ViewKey = (VIEWS.find((v) => v.key === view)?.key ?? "all") as ViewKey;

  const db = getDb();
  const [all, roster] = await Promise.all([
    db.select().from(rfp_opportunities).all(),
    db.select().from(people).all(),
  ]);
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));

  const rows: (RfpRow & { work_started_before_decision: boolean })[] = prioritize(all).map((r) => ({
    rfp_id: r.rfp_id,
    rfp_name: r.rfp_name,
    issuer_name: r.issuer_name,
    owner_name: r.opportunity_owner_id ? names.get(r.opportunity_owner_id) ?? r.opportunity_owner_id : null,
    lead_name: r.rfp_lead_id ? names.get(r.rfp_lead_id) ?? r.rfp_lead_id : null,
    lifecycle_state: r.lifecycle_state,
    support_tier: r.support_tier,
    submission_deadline: r.submission_deadline,
    submission_timezone: r.submission_timezone,
    next_action: r.next_action,
    next_action_due_at: r.next_action_due_at,
    blocker: r.blocker,
    package_completeness_state: r.package_completeness_state,
    work_started_before_decision: r.work_started_before_decision,
  }));

  const filtered = rows.filter((r) => {
    if (active === "due72") {
      const days = daysUntil(r.submission_deadline);
      return days !== null && days <= 3;
    }
    if (active === "pre-decision") return r.work_started_before_decision;
    if (active === "white-glove") return r.support_tier === "white_glove";
    return true;
  });

  return (
    <>
      <PageHeader
        title="Command center"
        lede="Deadline risk first, then anything blocked. Open a row to see where it stands, who owns it, and what is next."
        actions={<AddRfpDialog />}
      />

      <nav aria-label="Views" className="mb-4 flex flex-wrap gap-1 border-b border-border">
        {VIEWS.map((v) => {
          const on = v.key === active;
          return (
            <Link
              key={v.key}
              href={v.key === "all" ? "/work" : `/work?view=${v.key}`}
              aria-current={on ? "page" : undefined}
              className={`-mb-px rounded-t-sm border-b-2 px-3 py-2 text-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring ${
                on ? "border-accent font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {v.label}
            </Link>
          );
        })}
      </nav>

      <Panel className="overflow-x-auto" scrollLabel="RFPs table">
        {all.length === 0 ? (
          <EmptyState
            title="No RFPs loaded"
            body="No RFPs loaded. Load the demo data from Settings."
            action={
              <Button render={<Link href="/settings#demo-data" />}>Go to settings</Button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="Nothing in this view"
            body={`No RFP matches "${VIEWS.find((v) => v.key === active)?.label}". Switch back to All to see every RFP.`}
            action={
              <Button variant="outline" render={<Link href="/work" />}>Show all</Button>
            }
          />
        ) : (
          <RfpTable rows={filtered} />
        )}
      </Panel>
    </>
  );
}
