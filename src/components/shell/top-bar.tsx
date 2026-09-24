import { eq, inArray } from "drizzle-orm";
import { LoaderCircle } from "lucide-react";
import { headers } from "next/headers";
import { getDb } from "@/lib/domain/db";
import { content_items, jobs, rfp_opportunities } from "@/lib/domain/schema";
import { rfpShortName } from "@/components/rfp/short-name";
import { Tag } from "@/components/tsi/state-pill";
import { Breadcrumb } from "./breadcrumb";
import { PaletteTrigger } from "./palette-trigger";
import { isDemoMode } from "@/lib/shell/demo";

/** Names for the ids in the path. The path comes from the proxy (src/proxy.ts). */
async function crumbNames(): Promise<{ rfpName: string | null; itemTitle: string | null }> {
  const pathname = (await headers()).get("x-pathname") ?? "";
  const db = getDb();
  const rfpId = /^\/rfps\/([^/]+)/.exec(pathname)?.[1];
  const itemId = /^\/content\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  const rfp = rfpId ? db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfpId)).get() : undefined;
  const item = itemId ? db.select({ title: content_items.title }).from(content_items).where(eq(content_items.content_item_id, itemId)).get() : undefined;
  return {
    rfpName: rfp ? rfpShortName(rfp) : null,
    itemTitle: item ? (item.title.length > 60 ? `${item.title.slice(0, 58).trimEnd()}…` : item.title) : null,
  };
}

/** docs/ui/pages/shell.md top bar: breadcrumb, palette trigger, job tray, demo marker. Model spend moved to Settings and the RFP header. */
export async function TopBar() {
  const { rfpName, itemTitle } = await crumbNames();
  const running = getDb().select().from(jobs).where(inArray(jobs.status, ["queued", "running"])).all();
  return (
    <header className="flex h-11 min-w-0 flex-1 items-center gap-3 px-3 lg:px-5">
      <Breadcrumb rfpName={rfpName} itemTitle={itemTitle} />
      <div className="ml-auto flex shrink-0 items-center gap-3">
        {running.length > 0 && (
          <span className="flex items-center gap-1.5 text-xs font-medium text-activity" title={running.map((j) => j.progress_message ?? j.kind).join("\n")}>
            <LoaderCircle aria-hidden className="size-3.5 animate-[tsi-spin_900ms_linear_infinite]" />
            {running.length === 1 ? running[0].progress_message ?? `${running[0].kind} running` : `${running.length} jobs running`}
          </span>
        )}
        <PaletteTrigger />
        {isDemoMode() && <Tag>Demo data</Tag>}
      </div>
    </header>
  );
}
