import type { NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { fileResponse } from "@/lib/export/download";
import { isTableFormat, tableFile } from "@/lib/export/table";
import { isLibraryTab, libraryTable } from "@/lib/library/downloads";

export const dynamic = "force-dynamic";

/**
 * D-510. One Library tab's rows as CSV (`?format=csv`, the default) or Markdown (`?format=md`), for the
 * same address the tab was read at. Open to anyone who can see the Library, like the tabs themselves.
 * `/content/export/markdown` (D-153, the whole library as a zip of files) is its own route.
 */
export async function GET(request: NextRequest, { params }: RouteContext<"/content/export/[tab]">) {
  const { tab } = await params;
  if (!isLibraryTab(tab)) return new Response("No such Library tab.", { status: 404 });
  const format = request.nextUrl.searchParams.get("format") ?? "csv";
  if (!isTableFormat(format)) return new Response("Choose format=csv or format=md.", { status: 400 });
  const query = new URLSearchParams(request.nextUrl.searchParams);
  query.delete("format");
  const file = tableFile(libraryTable(getDb(), tab, query), format);
  return fileResponse(file.buffer, file.name, file.type);
}
