import { getDb } from "@/lib/domain/db";
import { XLSX_TYPE, fileResponse } from "@/lib/export/download";
import { peopleWorkbook } from "@/lib/people/export";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** People's subject areas, owners and backups as a workbook, for anyone who can read the page. */
export async function GET() {
  const { buffer, name } = await peopleWorkbook(getDb());
  return fileResponse(buffer, name, XLSX_TYPE);
}
