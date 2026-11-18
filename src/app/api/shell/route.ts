import { myRfpViewChoice } from "@/lib/shell/viewer-rfp-view";
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { canRead, shownMe, myViewer } from "@/lib/shell/me";
import { hasSiteAccess, isReviewPath } from "@/lib/shell/site-gate";
import { shellState } from "@/lib/shell/state";

export const dynamic = "force-dynamic";

/** The shell's counts, crumb names and jobs for the path the browser moved to; R10: `turn` is the Ask turn it watched running, to say how it ended. */
export async function GET(request: NextRequest) {
  // Workspace data: the site password, whatever path the request claims (D-046).
  if (!(await canRead(hasSiteAccess(request.headers.get("authorization"))))) return new NextResponse(null, { status: 401 });
  const path = request.nextUrl.searchParams.get("path") ?? "/";
  if (isReviewPath(path)) return new NextResponse(null, { status: 404 });
  return NextResponse.json(shellState(getDb(), path, await myViewer(), undefined, await shownMe(), request.nextUrl.searchParams.get("turn"), await myRfpViewChoice()), { headers: { "Cache-Control": "no-store" } });
}
