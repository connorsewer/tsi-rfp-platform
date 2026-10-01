import type { NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { fileResponse } from "@/lib/export/download";
import { libraryMarkdownZip } from "@/lib/library/markdown-export";

export const dynamic = "force-dynamic";

/**
 * D-153. The whole usable Library as Markdown files in a zip, for other tools to read. Open to anyone
 * who can see the Library, like the CSV beside it. Restricted answers stay out unless `restricted=1`.
 */
export async function GET(request: NextRequest) {
  const out = await libraryMarkdownZip(getDb(), { includeRestricted: request.nextUrl.searchParams.get("restricted") === "1" });
  return fileResponse(out.buffer, out.file_name, "application/zip");
}
