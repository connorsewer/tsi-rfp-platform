import { log } from "@/lib/log/logger";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Railway's deploy healthcheck (railway.json, D-107). Opening the database runs the migrations,
 * so a deploy whose migration fails answers 503 and is marked failed instead of serving errors.
 * Open without the site password; it says nothing about the workspace.
 */
export function GET() {
  try {
    getDb().get(sql`select 1`);
    return new Response("ok", { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    log.error("health", "the database did not open", { err: error });
    return new Response("database unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
