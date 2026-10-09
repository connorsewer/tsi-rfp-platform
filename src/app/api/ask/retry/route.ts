import { UI_MESSAGE_STREAM_HEADERS } from "ai";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { withKeepalive } from "@/lib/ask/keepalive";
import { resumeAskTurn } from "@/lib/ask/turn";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** A Retry names its turn and nothing else: the page, selection and questions are the turn's own, as saved. */
const Retry = z.strictObject({ turn_id: z.string().min(1).max(200) });

/**
 * WO-ask step 2 (S2d). Retry on a failed turn: the same turn resumes from the last step it saved
 * (`resumeAskTurn`), so what it did before it failed stays done and nothing runs twice. Keep going
 * on a paused turn is the same request (S2d-4): the turn's own status says which it is. Anyone
 * signed in may retry a turn of their own, as anyone may ask. The answer streams back as a turn's
 * does, named by the same turn. The proxy has already refused a cross-site request; this takes JSON only.
 */
export async function POST(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "retry" }), { status: 415 });
  const body = Retry.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refusal("request_shape", { says: "Name the turn to try again, and nothing else." }), { status: 400 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });

  const db = getDb();
  const started = await resumeAskTurn(db, { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask", correlation_id: `ask.${me.actorId}` }, body.data.turn_id);
  if (!started.ok) return NextResponse.json(started, { status: started.code === "busy" ? 409 : started.code === "not_allowed" ? 404 : 400 });

  return new Response(withKeepalive(started.stream, started.done), {
    headers: { ...UI_MESSAGE_STREAM_HEADERS, "x-ask-conversation": started.conversation_id, "x-ask-turn": started.turn_id },
  });
}
