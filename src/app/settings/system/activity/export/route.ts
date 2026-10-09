import { filtersFrom, orgActivityExport, toCsv } from "@/lib/activity/org-activity";
import { getDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { superAdmin } from "@/lib/shell/me";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * G-10b. The filtered record across every RFP as CSV (`?format=csv`, the default) or JSON, for a
 * super admin. Oldest first, up to 50,000 events; a cut-short file says so in a header. Each
 * download goes on the record itself, with the filters it used.
 */
export async function GET(request: Request) {
  const gate = await superAdmin();
  if (!gate.ok) return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const url = new URL(request.url);
  const filters = filtersFrom(url.searchParams);
  const json = url.searchParams.get("format") === "json";
  const db = getDb();
  const { rows, capped } = orgActivityExport(db, filters);
  const { before: _before, ...used } = filters;
  void _before;
  recordEvent(db, {
    correlation_id: `activity-export-${Date.now()}`,
    event_type: "activity.exported",
    actor_type: "user",
    actor_id: gate.me.actorId,
    reason: `${rows.length.toLocaleString("en-US")} events as ${json ? "JSON" : "CSV"}`,
    metadata: { filters: used, events: rows.length, capped, format: json ? "json" : "csv" },
  });
  const stamp = new Date().toISOString().slice(0, 10);
  const headers: Record<string, string> = {
    "Content-Type": json ? "application/json; charset=utf-8" : "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="activity-${stamp}.${json ? "json" : "csv"}"`,
    "Cache-Control": "no-store",
    "X-Events": String(rows.length),
  };
  if (capped) headers["X-Capped"] = "true";
  return new Response(json ? JSON.stringify({ filters: used, capped, events: rows }, null, 1) : toCsv(rows), { headers });
}
