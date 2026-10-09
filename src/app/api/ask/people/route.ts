import { NextResponse } from "next/server";
import { refusal } from "@/lib/actions/refusals";
import { askOn } from "@/lib/ask/flag";
import { getDb } from "@/lib/domain/db";
import { pickerRoster } from "@/lib/people/directory";
import { currentMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/**
 * R5b: the people Ask's "@" menu lists, as every picker in the app lists them: everyone on People,
 * by name and id, nothing more. A pick is only a convenience; the server resolves each mention
 * against the same roster when the message is sent (S2d-3). S2d Fork 5: the list matches what People
 * shows each role, and every signed-in role can open People with every name on it
 * (app/settings/people/page.tsx gates only its edit and sign-in columns), so everyone is listed.
 */
export async function GET() {
  if (!askOn()) return NextResponse.json(refusal("ask_off"), { status: 404 });
  const me = await currentMe();
  if (!me) return NextResponse.json(refusal("signed_out"), { status: 401 });
  const people = pickerRoster(getDb()).map((p) => ({ person_id: p.person_id, name: p.name }));
  return NextResponse.json({ ok: true, people }, { headers: { "Cache-Control": "no-store" } });
}
