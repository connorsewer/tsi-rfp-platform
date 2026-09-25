import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { canRead, me, myViewer } from "@/lib/shell/me";
import { hasSiteAccess, isReviewPath } from "@/lib/shell/site-gate";
import { shellState } from "@/lib/shell/state";

export const dynamic = "force-dynamic";

/** Audit T-08. The shell's counts, crumb names and jobs for the path the browser moved to. */
export async function GET(request: NextRequest) {
  // Workspace data: the site password, whatever path the request claims (D-046).
  if (!(await canRead(hasSiteAccess(request.headers.get("authorization"))))) return new NextResponse(null, { status: 401 });
  const path = request.nextUrl.searchParams.get("path") ?? "/";
  if (isReviewPath(path)) return new NextResponse(null, { status: 404 });
  return NextResponse.json(shellState(getDb(), path, await myViewer(), undefined, await me()), { headers: { "Cache-Control": "no-store" } });
}
