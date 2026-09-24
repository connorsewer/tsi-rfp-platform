import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { SNIPPET_BATCH, librarySearch, librarySnippets } from "@/lib/library/search";

export const dynamic = "force-dynamic";

/** Read-only. The Library search box fetches `?q=` here: every match, snippets for the first rows. Filters and sort stay on the client. */
export function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get("q") ?? "";
  return NextResponse.json(librarySearch(getDb(), q));
}

/** Read-only. Snippets for the rows the table scrolled to: `{ q, ids }` in, `{ q, snippets }` out. */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { q?: unknown; ids?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q : "";
  const ids = Array.isArray(body?.ids) ? body.ids.filter((x): x is string => typeof x === "string").slice(0, SNIPPET_BATCH) : [];
  return NextResponse.json({ q, snippets: librarySnippets(getDb(), q, ids) });
}
