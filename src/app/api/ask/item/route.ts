import { NextResponse } from "next/server";
import { z } from "zod";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { previewItem } from "@/lib/ask/item-preview";
import { ITEM_KINDS } from "@/lib/ask/items";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

const Query = z.object({ kind: z.enum(ITEM_KINDS), id: z.string().min(1).max(100), rfp_id: z.string().min(1).max(100).optional() });

/**
 * R2 touch: a tray chip's preview, read on the server as the person through the record's own page
 * view (`previewItem`). Select-only, never cached; a record the person can't see reads the same
 * as one that isn't there.
 */
export async function GET(req: Request) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const params = new URL(req.url).searchParams;
  const query = Query.safeParse({ kind: params.get("kind"), id: params.get("id"), rfp_id: params.get("rfp_id") ?? undefined });
  if (!query.success) return NextResponse.json(refusal("request_shape", { says: "A preview names a pinned record by its kind and id." }), { status: 400 });
  const person = { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "ask" as const, correlation_id: `ask.${me.actorId}` };
  const preview = await previewItem(getDb(), person, query.data);
  return NextResponse.json({ ok: true, preview }, { headers: { "Cache-Control": "no-store" } });
}
