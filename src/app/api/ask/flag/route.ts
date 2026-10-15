import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { flagTurn, unflagTurn, NOTE_MAX } from "@/lib/ask/turn-flags";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * "This was wrong." POST flags one of the person's own finished turns, with an optional line of
 * what was wrong; DELETE takes the flag back. Everyone signed in, viewers too: it is their own
 * conversation and a note about Ask's answer, not a change to a record. Anyone else's turn reads as
 * `turn_missing`. The proxy has already refused a cross-site request; this takes JSON only.
 */

const ID = z.string().min(1).max(200);
const Flag = z.strictObject({
  turn_id: ID,
  note: z
    .string()
    .max(NOTE_MAX * 4)
    .nullish(),
});
const Unflag = z.strictObject({ turn_id: ID });

const STATUS: Partial<Record<ActionRefusal["code"], number>> = {
  invalid_input: 400,
  signed_out: 401,
  not_allowed: 404,
};
const NO_STORE = { "Cache-Control": "no-store" };

async function who(): Promise<Principal | null> {
  const me = await currentMe();
  return me
    ? {
        person_id: me.personId,
        actor_id: me.actorId,
        role: me.role,
        via: "button",
        correlation_id: `ask-flag.${me.actorId}`,
      }
    : null;
}

async function bodyOf<T>(request: NextRequest, shape: z.ZodType<T>, says: string): Promise<T | NextResponse> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json"))
    return NextResponse.json(refusal("as_json", { what: "flag" }), {
      status: 415,
    });
  const body = shape.safeParse(await request.json().catch(() => null));
  return body.success ? body.data : NextResponse.json(refusal("request_shape", { says }), { status: 400 });
}

const answer = (result: { ok: true } | ActionRefusal) =>
  NextResponse.json(result, {
    status: result.ok ? 200 : (STATUS[result.code] ?? 400),
    headers: NO_STORE,
  });

export async function POST(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const body = await bodyOf(request, Flag, "Name the turn, and what was wrong if you want to say.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return NextResponse.json(refusal("signed_out"), { status: 401 });
  return answer(flagTurn(getDb(), principal, body.turn_id, body.note ?? null));
}

export async function DELETE(request: NextRequest) {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const body = await bodyOf(request, Unflag, "Name the turn to take the flag back from.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return NextResponse.json(refusal("signed_out"), { status: 401 });
  return answer(unflagTurn(getDb(), principal, body.turn_id));
}
