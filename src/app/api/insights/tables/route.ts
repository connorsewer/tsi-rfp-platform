import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import { isActionRefusal, type ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { askBlocksOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { addedIn, addTable, removeTable } from "@/lib/insights/kept";
import { signInOn } from "@/lib/shell/actor";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * D-191: Ask's tables on the person's Insights. GET says which of a turn's tables are there
 * (`turn`); POST adds one, named by its turn and tool call, never by its question; DELETE takes one
 * off. Everyone signed in, viewers too: it is their own read of pages they can read, and changes
 * no record of the work. Each add and removal writes one event on the person's own record (D-217),
 * the same the acts Ask takes write. Only while Ask's tables are on; anyone else's turn or table
 * reads as not there. The proxy has already refused a cross-site request; the writes take JSON only.
 */

const ID = z.string().min(1).max(200);
const Add = z.strictObject({ turn_id: ID, call: ID });
const Remove = z.strictObject({ table_id: ID });

const STATUS: Partial<Record<ActionRefusal["code"], number>> = { invalid_input: 400, signed_out: 401, not_allowed: 404 };
const NO_STORE = { "Cache-Control": "no-store" };

async function who(): Promise<Principal | null> {
  const me = await currentMe();
  return me ? { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "button", correlation_id: `insights-tables.${me.actorId}` } : null;
}

const on = () => signInOn() && askBlocksOn();
const off = () => NextResponse.json(refusal("ask_off"), { status: 404 });
const signedOut = () => NextResponse.json(refusal("signed_out"), { status: 401 });
const answer = (result: object | ActionRefusal) =>
  isActionRefusal(result) ? NextResponse.json(result, { status: STATUS[result.code] ?? 400, headers: NO_STORE }) : NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });

async function bodyOf<T>(request: NextRequest, shape: z.ZodType<T>, says: string): Promise<T | NextResponse> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "change" }), { status: 415 });
  const body = shape.safeParse(await request.json().catch(() => null));
  return body.success ? body.data : NextResponse.json(refusal("request_shape", { says }), { status: 400 });
}

export async function GET(request: NextRequest) {
  if (!on()) return off();
  const principal = await who();
  if (!principal) return signedOut();
  const turn = ID.safeParse(request.nextUrl.searchParams.get("turn"));
  if (!turn.success) return NextResponse.json(refusal("request_shape", { says: "Name the turn." }), { status: 400 });
  const added = addedIn(getDb(), principal, turn.data);
  return answer(isActionRefusal(added) ? added : { added });
}

export async function POST(request: NextRequest) {
  if (!on()) return off();
  const body = await bodyOf(request, Add, "Name the turn and the tool call that drew the table.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return signedOut();
  return answer(await addTable(getDb(), principal, body));
}

export async function DELETE(request: NextRequest) {
  if (!on()) return off();
  const body = await bodyOf(request, Remove, "Name the table to take off Insights.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return signedOut();
  return answer(removeTable(getDb(), principal, body.table_id));
}
