import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/domain/db";
import { csvCell } from "@/lib/export/csv";
import { everyWords } from "@/lib/facts/terms";
import { fact_values } from "@/lib/domain/schema";
import { eq } from "drizzle-orm";
import { companyName, FACT_COMPANIES } from "@/lib/facts/resolve";
import { filterFacts, isFactSort, sortFacts } from "@/lib/facts/registry-list";
import { libraryFactRows } from "@/lib/facts/registry-rows";
import { actorName } from "@/lib/shell/people";
import { peopleNames } from "@/lib/people/roster";
import { teamDay, tsiDayOf } from "@/lib/time/days";

export const dynamic = "force-dynamic";

const PROOF: Record<string, string> = { verified: "Verified", external_safe: "External-safe", needs_verification: "Needs verification", pending: "Pending sign-off", other: "Other" };
const STATE: Record<string, string> = { current: "Checked", due: "Due for a check", unowned: "No owner" };

/**
 * Library › Facts as a CSV (D-534): the rows the page shows for the same URL (proof, check, owner, cycle, find, sort),
 * with each company's own value (D-547) and who keeps each fact and when it is checked, so a fact's owner can work from Excel. Open to anyone who can see
 * the page, as the Library's CSV is. `csvCell` guards against formula injection.
 */
export function GET(request: NextRequest) {
  const db = getDb();
  const sp = request.nextUrl.searchParams;
  const sort = sp.get("sort");
  const rows = sortFacts(filterFacts(libraryFactRows(db), { proof: sp.get("proof"), check: sp.get("check"), owner: sp.get("owner"), cycle: sp.get("cycle"), q: sp.get("q") }), isFactSort(sort) ? sort : null);
  const roster = peopleNames(db);
  const day = (iso: string | null) => (iso ? tsiDayOf(iso) : "");

  // D-547: each company's own value beside TSI's; empty where the company reads TSI's.
  const own = new Map(db.select().from(fact_values).where(eq(fact_values.scope, "entity")).all().map((v) => [`${v.fact_id}:${v.scope_id}`, v.value_text] as const));
  const header = ["Fact", "Value", "Unit", ...FACT_COMPANIES.map(companyName), "Source", "Note", "Proof", "Expert", "Backup", "Last checked", "Checked by", "Cycle", "Next check", "State", "Id"];
  const lines = [header.map(csvCell).join(",")];
  for (const r of rows) {
    // A replaced registry row is kept by the row that replaced it, so its keeping cells stay empty.
    const s = r.superseded_by ? null : r.steward;
    lines.push(
      [
        r.label,
        r.value_text,
        r.unit ?? "",
        ...FACT_COMPANIES.map((c) => own.get(`${r.fact_id}:${c}`) ?? ""),
        r.source,
        r.note ?? "",
        PROOF[r.proof.kind] ?? r.proof.label,
        s?.owner?.name ?? "",
        s?.backup?.name ?? "",
        s ? day(s.checked_at) : "",
        s?.checked_by ? actorName(s.checked_by, roster) : "",
        s ? everyWords(s.review_every_days) : "",
        s ? day(s.due_at) : "",
        s ? STATE[s.state] : "Replaced",
        r.fact_id,
      ]
        .map(csvCell)
        .join(","),
    );
  }

  // BOM so Excel reads UTF-8.
  return new NextResponse(`﻿${lines.join("\r\n")}\r\n`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="tsi-facts-${teamDay()}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
