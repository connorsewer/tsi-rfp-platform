import { NextResponse, type NextRequest } from "next/server";
import type { Principal } from "@/lib/actions/principal";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { nextMove, rfpNames } from "@/lib/ask/next-move";
import { pageAct } from "@/lib/ask/page-act";
import { actsViewer } from "@/lib/ask/views/acts";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";
import { railActs } from "@/lib/shell/counts";

export const dynamic = "force-dynamic";

/**
 * The ghost next move for the RFP the person is on (`rfp=`), or on Today across their RFPs
 * (`page=today`), read when a turn ends or the page changes. It reads this person's own open acts,
 * as the rail does (`railActs`), and answers one of the app's sentences or nothing; an RFP they have no act on, or
 * one that isn't theirs to see, answers nothing the same way. On an RFP page (`on=`, its path) it also
 * answers the page's own next act for the empty state (D3, `pageAct`), or nothing.
 */
export async function GET(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const rfp_id = request.nextUrl.searchParams.get("rfp")?.slice(0, 200) ?? null;
  const today = !rfp_id && request.nextUrl.searchParams.get("page") === "today";
  const on = rfp_id ? (request.nextUrl.searchParams.get("on")?.slice(0, 300) ?? null) : null;
  const principal: Principal = { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask", correlation_id: `ask.${me.actorId}` };
  const viewer = actsViewer(principal);
  const db = getDb();
  // The rail's memo (D-555): this route is read on every page change and every turn's end, so it must
  // not work out the whole Today list fresh each time. It trails the clock by up to a minute, as the rail does.
  const { acts } = railActs(db, viewer);
  const next = today ? nextMove(acts, null, rfpNames(db, acts, me.actorId)) : nextMove(acts, rfp_id);
  const act = rfp_id && on ? await pageAct(db, principal, on, rfp_id) : null;
  return NextResponse.json({ ok: true, next, act }, { headers: { "Cache-Control": "no-store" } });
}
