import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Principal } from "@/lib/actions/principal";
import type { ActionRefusal } from "@/lib/actions/refusal";
import { refusal } from "@/lib/actions/refusals";
import { deleteConversation, findConversations, listConversations, pinConversation, renameConversation, shareConversation, TITLE_MAX, VIEWS } from "@/lib/ask/conversations";
import { askOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * R8 (D-188): Conversations. GET lists one view of the person's own conversations (`view`, with
 * `rfp` for This RFP and `before` for older ones) or searches them (`q`). PATCH renames, pins or
 * shares one (R8b, D-190), DELETE deletes one. Everyone signed in, viewers too: these are their own words, not the app's
 * records. Anyone else's conversation reads as `conversation_missing`. The proxy has already
 * refused a cross-site request; the writes take JSON only.
 */

const ID = z.string().min(1).max(100);
const Patch = z.union([z.strictObject({ id: ID, title: z.string().max(TITLE_MAX * 4) }), z.strictObject({ id: ID, pinned: z.boolean() }), z.strictObject({ id: ID, shared: z.boolean() })]);
const Delete = z.strictObject({ id: ID });

const STATUS: Partial<Record<ActionRefusal["code"], number>> = { invalid_input: 400, signed_out: 401, not_allowed: 404 };
const NO_STORE = { "Cache-Control": "no-store" };

async function who(): Promise<Principal | null> {
  const me = await currentMe();
  return me ? { person_id: me.personId, actor_id: me.actorId, role: me.role, via: "button", correlation_id: `ask-conversations.${me.actorId}` } : null;
}

const off = () => NextResponse.json(refusal("ask_off"), { status: 404 });
const signedOut = () => NextResponse.json(refusal("signed_out"), { status: 401 });
const answer = (result: { ok: true } | ActionRefusal) => NextResponse.json(result, { status: result.ok ? 200 : (STATUS[result.code] ?? 400), headers: NO_STORE });

async function bodyOf<T>(request: NextRequest, shape: z.ZodType<T>, says: string): Promise<T | NextResponse> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return NextResponse.json(refusal("as_json", { what: "change" }), { status: 415 });
  const body = shape.safeParse(await request.json().catch(() => null));
  return body.success ? body.data : NextResponse.json(refusal("request_shape", { says }), { status: 400 });
}

export async function GET(request: NextRequest) {
  if (!askOn()) return off();
  const principal = await who();
  if (!principal) return signedOut();
  const query = request.nextUrl.searchParams;
  const q = query.get("q");
  if (q !== null) return NextResponse.json({ ok: true, conversations: findConversations(getDb(), principal, q), more: false }, { headers: NO_STORE });
  const view = VIEWS.find((v) => v === query.get("view")) ?? "recent";
  return NextResponse.json({ ok: true, ...listConversations(getDb(), principal, { view, rfp_id: query.get("rfp"), before: query.get("before") }) }, { headers: NO_STORE });
}

export async function PATCH(request: NextRequest) {
  if (!askOn()) return off();
  const body = await bodyOf(request, Patch, "Name the conversation, and its new name, whether it's pinned or whether it's shared.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return signedOut();
  const db = getDb();
  if ("shared" in body) return answer(shareConversation(db, principal, body.id, body.shared));
  return answer("title" in body ? renameConversation(db, principal, body.id, body.title) : pinConversation(db, principal, body.id, body.pinned));
}

export async function DELETE(request: NextRequest) {
  if (!askOn()) return off();
  const body = await bodyOf(request, Delete, "Name the conversation to delete.");
  if (body instanceof NextResponse) return body;
  const principal = await who();
  if (!principal) return signedOut();
  return answer(deleteConversation(getDb(), principal, body.id));
}
