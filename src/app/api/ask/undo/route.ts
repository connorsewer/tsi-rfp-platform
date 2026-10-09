import { revalidatePath } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { principalFromRequest } from "@/lib/actions/server";
import { askOn } from "@/lib/ask/flag";
import { undoTurn } from "@/lib/ask/undo";
import { getDb } from "@/lib/domain/db";

export const dynamic = "force-dynamic";

const Undo = z.object({ turn_id: z.string().min(1).max(200) });

/** The status an undo's refusal is sent with: who may undo, a turn still running, a change that moved on. */
const STATUS: Partial<Record<ActionRefusal["code"], number>> = { invalid_input: 400, signed_out: 401, read_only: 403, super_admin: 403, not_allowed: 403, moved_on: 409 };

/**
 * WO-ask step 2 (S2c): Undo this turn. The person whose turn it was takes back what it changed
 * (`undoTurn`), newest first; the answer lists what came back and what stays. It needs Ask on and a
 * person who can write, not Ask's acts: once the switch is off, Ask makes no change, but a person can
 * still take back one it made. The proxy has already refused a cross-site request; this takes JSON only.
 */
export async function POST(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "undo" }), { status: 415 });
  const body = Undo.safeParse(await request.json().catch(() => null));
  if (!body.success) return NextResponse.json(refusal("request_shape", { says: "Name the turn to undo." }), { status: 400 });

  const who = await principalFromRequest("writer", "undo");
  if (!who.ok) return NextResponse.json(who, { status: STATUS[who.code] ?? 403 });

  const result = undoTurn(getDb(), who.principal, body.data.turn_id);
  // A stop part way still took the newer changes back, so their pages read again either way.
  for (const path of result.refresh ?? []) revalidatePath(path, "layout");
  return NextResponse.json(result, { status: result.ok ? 200 : (STATUS[result.code] ?? 400), headers: { "Cache-Control": "no-store" } });
}
