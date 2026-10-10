import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { workflowsFor } from "@/lib/ask/workflows";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

const Path = z.string().startsWith("/").max(500);

/**
 * WO-ask step 2 (S2d-4): what the composer's "/" menu offers this person on this page, each with
 * the words it sends. Who they are comes from their session and the page from the panel; a turn
 * that names a workflow is checked against the same list (`startAskTurn`), so a menu this person
 * wasn't offered can't be run by sending its name.
 */
export async function GET(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const path = Path.safeParse(request.nextUrl.searchParams.get("path") ?? undefined);
  if (!path.success) return NextResponse.json(refusal("request_shape", { says: "Name the page the person is on." }), { status: 400 });
  const workflows = workflowsFor({ role: me.role }, path.data).map(({ slash, label, says }) => ({ slash, label, says }));
  return NextResponse.json({ ok: true, workflows }, { headers: { "Cache-Control": "no-store" } });
}
