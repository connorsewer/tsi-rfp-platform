import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { chainProgress } from "@/lib/chain/status";
import { canRead, shownMe } from "@/lib/shell/me";
import { hasSiteAccess } from "@/lib/shell/site-gate";
import { hiddenRfp } from "@/lib/shell/missing";

export const dynamic = "force-dynamic";

/**
 * D-557. What the stage bar's line shows while a step runs on this RFP: jobs only, a few small reads. The line polls
 * this instead of reading the whole page again, and reads the page only when something on it moved.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/api/rfps/[rfp_id]/chain">) {
  // Workspace data: the site password and a reader, as the shell's own call (D-046).
  if (!(await canRead(hasSiteAccess(request.headers.get("authorization"))))) return new NextResponse(null, { status: 401 });
  const { rfp_id } = await params;
  const db = getDb();
  // D-132: a practice RFP this person can't see answers as missing, as its page does.
  if (hiddenRfp(db, rfp_id, (await shownMe()).actorId)) return new NextResponse(null, { status: 404 });
  return NextResponse.json(chainProgress(db, rfp_id), { headers: { "Cache-Control": "no-store" } });
}
