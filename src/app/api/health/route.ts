import { sql } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { log } from "@/lib/log/logger";
import { missingPrograms } from "@/lib/shell/outside-programs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Railway's deploy healthcheck (railway.json, D-107). Opening the database runs the migrations,
 * so a deploy whose migration fails answers 503 and is marked failed instead of serving errors.
 * D-386: so does an image missing a program the app starts (lib/shell/outside-programs.ts), which
 * would otherwise fail only when someone uses that feature.
 * Open without the site password; it says nothing about the workspace.
 *
 * `?deep=1` is for a super admin only (signed in, or the site password with sign-in off):
 * queue depth, failing timers, backup age, disk and provider reachability, as JSON. Anyone else
 * gets the plain answer, so the open path still says nothing more than ok.
 */
export async function GET(request: Request) {
  try {
    getDb().get(sql`select 1`);
  } catch (error) {
    log.error("health", "the database did not open", { err: error });
    return new Response("database unavailable", { status: 503, headers: NO_STORE });
  }
  const missing = missingPrograms();
  if (missing.length) {
    log.error("health", "programs the app starts are missing", { missing });
    return new Response(`missing programs: ${missing.join(", ")}`, { status: 503, headers: NO_STORE });
  }
  if (new URL(request.url).searchParams.get("deep") !== "1") return new Response("ok", { headers: NO_STORE });
  // Loaded only here, so the plain healthcheck stays as light as before.
  const me = await (await import("@/lib/shell/me")).currentMe().catch(() => null);
  if (me?.role !== "super_admin") return new Response("ok", { headers: NO_STORE });
  const { deepHealth } = await import("@/lib/shell/deep-health");
  const report = await deepHealth(getDb());
  return Response.json(report, { status: report.ok ? 200 : 503, headers: NO_STORE });
}
