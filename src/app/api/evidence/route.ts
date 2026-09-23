import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { loadEvidence, parseEvidenceRef } from "@/lib/evidence/load";

export const dynamic = "force-dynamic";

/** Read-only. The global evidence panel fetches `?ev=` here (IA.md call 4). */
export function GET(request: NextRequest) {
  const ref = parseEvidenceRef(request.nextUrl.searchParams.get("ev"));
  if (!ref) return NextResponse.json({ kind: "missing", message: "That evidence link isn't one this app understands." }, { status: 400 });
  return NextResponse.json(loadEvidence(getDb(), ref));
}
