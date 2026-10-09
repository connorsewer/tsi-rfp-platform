import { getDb } from "@/lib/domain/db";
import { recordEvent } from "@/lib/domain/events";
import { promptOf } from "@/lib/ai-gateway/prompts";
import { superAdmin } from "@/lib/shell/me";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const HEADERS = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * G-27b. The prompt behind an AI run, as plain text, for a super admin reading a run in the
 * evidence panel. A super admin sees every RFP, so nothing weaker gates it: the same gate as a
 * super-admin edit, which with sign-in off also wants the admin unlock (D-075). Anyone else gets
 * "not found", the same as a prompt that wasn't kept. Each read is a `prompt.read` event (who read
 * which prompt, never its words), so reading what a model was sent is on the record too.
 */
export async function GET(_request: Request, ctx: RouteContext<"/api/prompts/[hash]">) {
  const { hash } = await ctx.params;
  const gate = await superAdmin();
  const db = getDb();
  const p = gate.ok && /^[0-9a-f]{64}$/.test(hash) ? promptOf(db, hash) : null;
  if (!gate.ok || !p) return new Response("No prompt is kept for this run.", { status: 404, headers: HEADERS });
  recordEvent(db, {
    correlation_id: `prompt-${hash}`,
    rfp_id: null,
    event_type: "prompt.read",
    actor_type: "user",
    actor_id: gate.me.actorId,
    reason: "Read the prompt an AI run was sent.",
    related_object_type: "ai_prompt",
    related_object_id: hash,
    metadata: { task_id: p.task_id, task_version: p.task_version },
  });
  const body = `${p.task_id} v${p.task_version} · sent ${p.created_at} · ${p.prompt_hash}\n\n===== System =====\n\n${p.system}\n\n===== User =====\n\n${p.user}\n`;
  return new Response(body, { headers: HEADERS });
}
