import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { parseEvidenceRef } from "@/lib/evidence/load";
import { loadEvidenceFor } from "@/lib/evidence/practice";
import { mayEdit } from "@/lib/auth/may";
import { EVIDENCE_SHAPE } from "@/lib/evidence/shape";
import { me, shownMe } from "@/lib/shell/me";

export const dynamic = "force-dynamic";

/** Read-only. The global evidence panel fetches `?ev=` here (IA.md call 4), as the person asking (D-132). */
export async function GET(request: NextRequest) {
  const ref = parseEvidenceRef(request.nextUrl.searchParams.get("ev"));
  // Every answer carries the shape the panel checks (shape.ts), and is never kept by the browser: a read is always this build's.
  const headers = { "Cache-Control": "no-store" };
  if (!ref) return NextResponse.json({ kind: "missing", message: "That evidence link is not one this app understands.", shape: EVIDENCE_SHAPE }, { status: 400, headers });
  const evidence = loadEvidenceFor(getDb(), ref, (await me()).actorId);
  // A fact's keeping pickers read the same word as Library › Facts' rows: whether the person, as the page shows them, edits.
  if (evidence.kind === "fact") evidence.can_edit = mayEdit((await shownMe()).role);
  return NextResponse.json({ ...evidence, shape: EVIDENCE_SHAPE }, { headers });
}
