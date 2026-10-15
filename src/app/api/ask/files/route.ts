import { NextResponse, type NextRequest } from "next/server";
import { refusal } from "@/lib/actions/refusals";
import { storeAskFile } from "@/lib/attached/files";
import { askActsOn, mayAct } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { currentMe } from "@/lib/shell/me";
import { REQUEST_LIMITS } from "@/lib/shell/request-guard";

export const dynamic = "force-dynamic";

const said = (message: string, status: number) => NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * D-218. A file attached in Ask's composer, one per request, stored once for the person who sent it
 * (`lib/attached/files.ts`); the message names it by the id this returns. Only while Ask may act, and only
 * for a writer or a super admin: placing a file is an act's, and a viewer has none.
 *
 * The proxy has already refused a write from another site (no matching Origin), counted the post
 * against the address's limit and refused a body past `REQUEST_LIMITS.uploadBytes` by its length.
 * This asks for that length too, before reading anything, and takes a form with one field, `file`,
 * holding one file. Nothing it was sent makes a path.
 */
export async function POST(request: NextRequest) {
  if (!askActsOn()) return NextResponse.json(refusal("ask_acts_route_off"), { status: 404 });
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return said("Send the file as a form.", 415);
  const length = Number(request.headers.get("content-length") ?? "");
  if (!Number.isFinite(length) || length <= 0) return said("Send the file with its length.", 411);
  if (length > REQUEST_LIMITS.uploadBytes) return said(`Ask takes files up to ${Math.round(REQUEST_LIMITS.uploadBytes / 1024 / 1024)} MB.`, 413);

  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  if (!mayAct({ role: me.role })) return NextResponse.json(refusal("role_writer"), { status: 403 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return said("Send the file as a form.", 400);
  }
  const entries = [...form.entries()];
  const [only] = entries;
  if (entries.length !== 1 || only[0] !== "file" || typeof only[1] === "string") return said("Send one file, and nothing else.", 400);
  const file = only[1];

  const stored = storeAskFile(getDb(), me.actorId, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()) });
  return stored.ok ? NextResponse.json(stored, { headers: { "Cache-Control": "no-store" } }) : said(stored.message, stored.status);
}
