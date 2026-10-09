import { getDb } from "@/lib/domain/db";
import { errorText, log } from "@/lib/log/logger";
import { parseCspReports, recordCspReports } from "@/lib/shell/csp-report";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A report post is a few kilobytes; anything far larger isn't one. */
const MAX_BYTES = 64 * 1024;

/**
 * G-32a. Where browsers post what the page script policy blocked (csp.ts names it in report-uri).
 * Open without a session or the site password, as browsers send reports without either; it keeps
 * only the redacted rule and counts it, and answers nothing a caller could read.
 */
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return new Response(null, { status: 413 });
  const body = await request.text();
  if (body.length > MAX_BYTES) return new Response(null, { status: 413 });
  try {
    recordCspReports(getDb(), parseCspReports(body));
  } catch (error) {
    log.error("csp", "report not counted", { err: errorText(error) });
  }
  return new Response(null, { status: 204 });
}
