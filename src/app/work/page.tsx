import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader, Panel } from "@/components/rfp/page-header";
import { CommandCenterTable, type CommandCenterRow } from "@/components/work/command-center-table";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { hoursUntil, prioritize } from "@/lib/shell/prioritize";
import { rfpSignalCounts } from "@/lib/intake/intake";
import { AddRfpDialog } from "./add-rfp-dialog";

export const metadata = { title: "Command center · TSI RFX platform" };
export const dynamic = "force-dynamic";

const NO_SIGNALS = { open_gate_count: 0, at_risk_milestone_count: 0, awaiting_sme_count: 0 };

const VIEWS = [
  { key: "all", label: "All", empty: "No RFP is open yet." },
  { key: "due72", label: "Due within 72 hours", empty: "Nothing is due inside 72 hours." },
  { key: "pre-decision", label: "Pre-decision work", empty: "No work has started ahead of a pursuit decision." },
  { key: "white-glove", label: "White glove", empty: "No pursuit is on the white glove tier." },
  { key: "awaiting-decision", label: "Awaiting decision", empty: "No pursuit decision is waiting." },
  { key: "awaiting-sme", label: "Awaiting SME", empty: "No SME question is waiting on an answer." },
] as const;

type ViewKey = (typeof VIEWS)[number]["key"];

export default async function CommandCenterPage({ searchParams }: PageProps<"/work">) {
  const { view } = await searchParams;
  const active = (VIEWS.find((v) => v.key === view)?.key ?? "all") as ViewKey;
  const activeView = VIEWS.find((v) => v.key === active)!;

  const db = getDb();
  const all = db.select().from(rfp_opportunities).all();
  const roster = db.select().from(people).all();
  const counts = rfpSignalCounts(db);
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const now = new Date();

  const rows: Array<CommandCenterRow & { work_started_before_decision: boolean }> = all.map((r) => ({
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
    ...(counts.get(r.rfp_id) ?? NO_SIGNALS),
  }));

  const filtered = prioritize(rows, now).filter((r) => {
    switch (active) {
      case "due72": {
        const hours = hoursUntil(r.submission_deadline, now);
        return hours !== null && hours < 72;
      }
      case "pre-decision":
        return r.lifecycle_state === "work_started_decision_pending";
      case "white-glove":
        return r.support_tier === "white_glove";
      case "awaiting-decision":
        return r.lifecycle_state === "decision_pending";
      case "awaiting-sme":
        return r.awaiting_sme_count > 0;
      default:
        return true;
    }
  });

  return (
    <>
      <PageHeader
        title="Command center"
        lede="Deadline risk first, then anything blocked. Every row carries where it stands, who owns it and what is next — open the handoff card to hand it over."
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
            title="No RFPs yet"
            body="Nothing is in flight. Convert an item from the intake queue, or add an RFP by hand and upload its package."
            action={<Button nativeButton={false} render={<Link href="/intake" />}>Open the intake queue</Button>}
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="Nothing in this view"
            body={`${activeView.empty} Switch back to All to see every RFP.`}
            action={
              <Button variant="outline" nativeButton={false} render={<Link href="/work" />}>Show all</Button>
            }
          />
        ) : (
          <CommandCenterTable rows={filtered} now={now} />
        )}
      </Panel>

      {all.length > 0 && (
        <p className="mt-3 max-w-3xl text-pretty text-sm text-muted-foreground">
          Showing {filtered.length} of {all.length}. Gate and milestone counts come from the RFP&rsquo;s own records, not an estimate; an empty count means nothing has been recorded yet.
        </p>
      )}
    </>
  );
}
