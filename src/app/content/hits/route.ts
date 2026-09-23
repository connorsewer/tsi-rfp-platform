import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { SEARCH_LIMIT, searchLibrary } from "@/lib/library/search";

export const dynamic = "force-dynamic";

/** Read-only. The Library search box fetches `?q=` here; filters and sort stay on the client. */
export function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get("q") ?? "";
  return NextResponse.json({ q, limit: SEARCH_LIMIT, hits: searchLibrary(getDb(), q) });
}
