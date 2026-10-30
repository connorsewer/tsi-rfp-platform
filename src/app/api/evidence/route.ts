import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { parseEvidenceRef } from "@/lib/evidence/load";
import { loadEvidenceFor } from "@/lib/evidence/practice";
import { me } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** Read-only. The global evidence panel fetches `?ev=` here (IA.md call 4), as the person asking (D-132). */
export async function GET(request: NextRequest) {
  const ref = parseEvidenceRef(request.nextUrl.searchParams.get("ev"));
  if (!ref) return NextResponse.json({ kind: "missing", message: "That evidence link is not one this app understands." }, { status: 400 });
  return NextResponse.json(loadEvidenceFor(getDb(), ref, (await me()).actorId));
}
