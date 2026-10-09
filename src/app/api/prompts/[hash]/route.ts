import { getDb } from "@/lib/domain/db";
import { promptOf } from "@/lib/ai-gateway/prompts";
import { superAdmin } from "@/lib/shell/me";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * G-27b. The prompt behind an AI run, as plain text, for a super admin reading a run in the
 * evidence panel. A super admin sees every RFP, so nothing weaker gates it: the same gate as a
 * super-admin edit, which with sign-in off also wants the admin unlock (D-075). Anyone else gets
 * "not found", the same as a prompt that wasn't kept.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/prompts/[hash]">) {
  const { hash } = await ctx.params;
  const p = (await superAdmin()).ok && /^[0-9a-f]{64}$/.test(hash) ? promptOf(getDb(), hash) : null;
  if (!p) return new Response("No prompt is kept for this run.", { status: 404, headers: HEADERS });
  const body = `${p.task_id} v${p.task_version} · sent ${p.created_at} · ${p.prompt_hash}\n\n===== System =====\n\n${p.system}\n\n===== User =====\n\n${p.user}\n`;
  return new Response(body, { headers: HEADERS });
}
