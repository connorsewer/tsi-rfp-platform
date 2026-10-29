import { getDb } from "@/lib/domain/db";
import { fileResponse, XLSX_TYPE } from "@/lib/export/download";
import { EXPORT_VIEWS, insightsWorkbook, type ExportView } from "@/lib/insights/export";
import { parseFilter } from "@/lib/insights/filter";
import { crmSyncedAt } from "@/lib/insights/freshness";

export const dynamic = "force-dynamic";

/**
 * Insights as an Excel download (D-327): `view` names the view, `part` is "summary" (every card), "rows" (every RFP)
 * or one card's key; `period`, `company` and `writer` are the filter row's. Everyone who can open Insights can download what it shows; nothing is written.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const view = params.get("view") as ExportView | null;
  const part = params.get("part") ?? "summary";
  if (!view || !EXPORT_VIEWS.includes(view) || !/^[a-z0-9_-]{1,40}$/.test(part)) return new Response("Name an Insights view and what to download.", { status: 400 });
  const db = getDb();
  // D-327: the filter row's choices ride along, read as the page reads them.
  const file = await insightsWorkbook(db, { view, part, crmAt: crmSyncedAt(db), filter: parseFilter(params, view) });
  if (!file) return new Response("That card is not on this view.", { status: 404 });
  return fileResponse(file.buffer, file.name, XLSX_TYPE);
}
