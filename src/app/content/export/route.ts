import type { NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { fileResponse } from "@/lib/export/download";
import { tableFile } from "@/lib/export/table";
import { libraryTable } from "@/lib/library/downloads";

export const dynamic = "force-dynamic";

/**
 * The Entries CSV at its first address, kept for links made before D-510: the same file as
 * `/content/export/entries`, the set the list shows for the same search, filters and sort.
 */
export function GET(request: NextRequest) {
  const file = tableFile(libraryTable(getDb(), "entries", request.nextUrl.searchParams), "csv");
  return fileResponse(file.buffer, file.name, file.type);
}
