import { NextResponse, type NextRequest } from "next/server";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { nextMove, rfpNames } from "@/lib/ask/next-move";
import { actsViewer } from "@/lib/ask/views/acts";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";
import { openActs } from "@/lib/today/acts";

export const dynamic = "force-dynamic";

/**
 * The ghost next move for the RFP the person is on (`rfp=`), or on Today across their RFPs
 * (`page=today`), read when a turn ends or the page changes. It reads this person's own open acts,
 * as Today does, and answers one of the app's sentences or nothing; an RFP they have no act on, or
 * one that isn't theirs to see, answers nothing the same way.
 */
export async function GET(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const rfp_id = request.nextUrl.searchParams.get("rfp")?.slice(0, 200) ?? null;
  const today = !rfp_id && request.nextUrl.searchParams.get("page") === "today";
  const viewer = actsViewer({ person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask", correlation_id: `ask.${me.actorId}` });
  const db = getDb();
  const acts = openActs(db, viewer);
  const next = today ? nextMove(acts, null, rfpNames(db, acts, me.actorId)) : nextMove(acts, rfp_id);
  return NextResponse.json({ ok: true, next }, { headers: { "Cache-Control": "no-store" } });
}
