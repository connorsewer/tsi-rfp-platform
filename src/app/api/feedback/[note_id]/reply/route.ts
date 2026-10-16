import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { refusal } from "@/lib/actions/refusals";
import { getDb } from "@/lib/domain/db";
import { FEEDBACK_STATUS } from "@/lib/domain/enums";
import { answersFeedback, REPLY_MAX, replyToFeedback } from "@/lib/feedback/notes";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const Reply = z.strictObject({
  body: z
    .string()
    .max(REPLY_MAX * 2)
    .nullish(),
  status: z.enum(FEEDBACK_STATUS).nullish(),
});

/**
 * D-239. A reply on a feedback note: its sender's follow-up, or a super admin's answer, who may also
 * set where it stands. Anyone else's note reads as missing. JSON only; the proxy has refused a cross-site post.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/api/feedback/[note_id]/reply">) {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "reply" }), { status: 415 });
  const body = Reply.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refusal("request_shape", { says: "Send the reply's words, and where it stands if you answer feedback." }), { status: 400 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const { note_id } = await ctx.params;
  const db = getDb();
  const done = replyToFeedback(db, { actor_id: me.actorId, answers: me.role === "super_admin" && answersFeedback(db, me.actorId) }, note_id, body.data);
  return NextResponse.json(done, { status: done.ok ? 200 : done.code === "not_allowed" ? 404 : 400, headers: NO_STORE });
}
