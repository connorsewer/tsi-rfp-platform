import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { costSummary, formatUsd } from "@/lib/shell/cost-summary";
import { Breadcrumb } from "./breadcrumb";
import { MobileNav } from "./mobile-nav";

/** The RFP name, when the person is inside an RFP workspace. Path comes from middleware. */
async function currentRfpName(): Promise<string | null> {
  const pathname = (await headers()).get("x-pathname") ?? "";
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  if (!rfpId) return null;
  const row = await getDb()
    .select({ rfp_name: rfp_opportunities.rfp_name })
    .from(rfp_opportunities)
    .where(eq(rfp_opportunities.rfp_id, rfpId))
    .get();
  return row?.rfp_name ?? null;
}

export async function TopBar() {
  const [{ total_usd }, rfpName] = await Promise.all([costSummary(), currentRfpName()]);
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b border-border bg-card px-4 lg:px-6">
      <MobileNav />
      <Breadcrumb rfpName={rfpName} />
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <span className="hidden whitespace-nowrap rounded-sm border border-border bg-muted px-2 py-1 text-xs text-muted-foreground sm:inline">
          Demo data
        </span>
        <span className="whitespace-nowrap rounded-sm border border-border px-2 py-1 text-xs tabular-nums text-muted-foreground">
          <span className="hidden sm:inline">Model spend </span>
          <span className="sr-only sm:hidden">Model spend </span>
          <span className="font-semibold text-foreground">{formatUsd(total_usd)}</span>
        </span>
      </div>
    </header>
  );
}
