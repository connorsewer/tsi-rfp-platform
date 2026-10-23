import ExcelJS from "exceljs";
import type { Db } from "@/lib/domain/db";
import { label } from "@/lib/rfp/labels";
import { directoryView, type DirectoryArea } from "@/lib/people/directory";
import { teamZone } from "@/lib/time/zone";

/** "Pricing: rate cards" under the Pricing group reads "Rate cards"; the group already names the area. */
export function subjectIn(domain: string, subject: string | null): string {
  if (!subject) return label(domain);
  const prefix = `${label(domain)}:`;
  return subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject.slice(prefix.length).trim().replace(/^./, (c) => c.toUpperCase()) : subject;
}

export interface PeopleSheetRow {
  group: string;
  subject: string;
  line: string;
  owner: string;
  ownerTitle: string;
  backup: string;
  backupTitle: string;
}

/** An empty seat says which one, for a leader scanning the column, naming who left it when nobody has taken their place. */
function seat(a: DirectoryArea, role: "owner" | "backup"): { name: string; title: string } {
  const c = a[role];
  if (c) return { name: c.name, title: c.title ?? "" };
  const none = role === "owner" ? "No owner" : "No backup";
  return { name: a.left.length > 0 ? `${none} (${a.left.join(" and ")} left)` : none, title: "" };
}

/**
 * The subject areas as People shows them, in the same order: who owns each and who backs them up,
 * with their titles. Names and titles only; phones and emails stay in Signet.
 */
export function peopleSheetRows(db: Db): PeopleSheetRow[] {
  const { areas, domains } = directoryView(db);
  const shown = new Set(domains);
  return areas
    .filter((a) => shown.has(a.domain))
    .map((a) => {
      const owner = seat(a, "owner");
      const backup = seat(a, "backup");
      return {
        group: label(a.domain),
        subject: subjectIn(a.domain, a.subject),
        line: a.line_of_business ? label(a.line_of_business) : "",
        owner: owner.name,
        ownerTitle: owner.title,
        backup: backup.name,
        backupTitle: backup.title,
      };
    })
    .sort((a, b) => a.group.localeCompare(b.group));
}

/** People's subject areas as a workbook a leader can mark up: one sheet, a blank column for their comments. */
export async function peopleWorkbook(db: Db, now: Date = new Date()): Promise<{ buffer: Buffer; name: string; rows: number }> {
  const rows = peopleSheetRows(db);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Subject areas");
  ws.columns = [
    { header: "Group", key: "group", width: 22 },
    { header: "Subject area", key: "subject", width: 40 },
    { header: "Line of business", key: "line", width: 18 },
    { header: "Owner", key: "owner", width: 24 },
    { header: "Owner's title", key: "ownerTitle", width: 30 },
    { header: "Backup", key: "backup", width: 24 },
    { header: "Backup's title", key: "backupTitle", width: 30 },
    { header: "Comments", key: "comments", width: 40 },
  ];
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: ws.columns.length } };
  for (const r of rows) ws.addRow(r).alignment = { vertical: "top", wrapText: true };
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, name: `Signet subject areas ${now.toLocaleDateString("en-CA", { timeZone: teamZone() })}.xlsx`, rows: rows.length };
}
