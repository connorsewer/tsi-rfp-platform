import { notFound } from "next/navigation";
import { WorkspaceHeader } from "@/components/rfp/workspace-header";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { costForRfp } from "@/lib/ai-gateway/cost";
import { DEMO_ACTOR_ID } from "@/lib/shell/actor";
import { ActiveTab } from "./active-tab";

export const dynamic = "force-dynamic";

export default async function RfpWorkspaceLayout({ children, params }: LayoutProps<"/rfps/[rfp_id]">) {
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = await db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) notFound();

  const roster = await db.select().from(people).all();
  const names = new Map(roster.map((p) => [p.person_id, p.name] as const));
  const { total_usd } = await costForRfp(rfp_id, db);

  return (
    <>
      <WorkspaceHeader
        rfp_id={rfp.rfp_id}
        rfp_name={rfp.rfp_name}
        issuer_name={rfp.issuer_name}
        lifecycle_state={rfp.lifecycle_state}
        support_tier={rfp.support_tier}
        submission_deadline={rfp.submission_deadline}
        submission_timezone={rfp.submission_timezone}
        owner_name={rfp.opportunity_owner_id ? names.get(rfp.opportunity_owner_id) ?? rfp.opportunity_owner_id : null}
        lead_name={rfp.rfp_lead_id ? names.get(rfp.rfp_lead_id) ?? rfp.rfp_lead_id : null}
        next_action={rfp.next_action}
        next_action_due_at={rfp.next_action_due_at}
        blocker={rfp.blocker}
        cost_usd={total_usd}
        owner_id={rfp.opportunity_owner_id}
        lead_id={rfp.rfp_lead_id}
        actor_id={DEMO_ACTOR_ID}
        roster={roster.map((p) => ({ person_id: p.person_id, name: p.name }))}
      />
      <ActiveTab rfpId={rfp.rfp_id} />
      {children}
    </>
  );
}
