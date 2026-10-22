import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { openDb, type Db } from "@/lib/domain/db";
import * as S from "@/lib/domain/schema";
import { peopleSheetRows, peopleWorkbook } from "./export";

function person(db: Db, name: string, title: string | null, email: string | null = null) {
  return db.insert(S.people).values({ name, title, email, phone: "555-0101" }).returning().get();
}

function seed() {
  const db = openDb(":memory:");
  const shivam = person(db, "Shivam Raykhere", "Pricing Director", "shivam@example.com");
  const jo = person(db, "Jo Backup", null);
  db.insert(S.domain_owners).values({ person_id: shivam.person_id, domain: "pricing", subdomain: "Pricing: rate cards", role_type: "primary" }).run();
  db.insert(S.domain_owners).values({ person_id: jo.person_id, domain: "pricing", subdomain: "Pricing: rate cards", role_type: "backup" }).run();
  db.insert(S.domain_owners).values({ person_id: jo.person_id, domain: "compliance", subdomain: "Audits", role_type: "backup", line_of_business: "TSI_CANADA" }).run();
  return db;
}

describe("people export", () => {
  it("lists each subject area with its owner, backup and their titles, and says when a seat is empty", () => {
    const rows = peopleSheetRows(seed());
    expect(rows).toEqual([
      { group: "Compliance", subject: "Audits", line: "TSI Canada", owner: "No owner", ownerTitle: "", backup: "Jo Backup", backupTitle: "" },
      { group: "Pricing", subject: "Rate cards", line: "", owner: "Shivam Raykhere", ownerTitle: "Pricing Director", backup: "Jo Backup", backupTitle: "" },
    ]);
  });

  it("leaves out an area in a group People doesn't draw", () => {
    const db = seed();
    const [p] = db.select().from(S.people).all();
    db.insert(S.domain_owners).values({ person_id: p.person_id, domain: "not_a_topic", subdomain: "Stray", role_type: "primary" }).run();
    expect(peopleSheetRows(db).map((r) => r.subject)).toEqual(["Audits", "Rate cards"]);
  });

  it("writes one sheet with the header, the rows and no phones or emails", async () => {
    const { buffer, name, rows } = await peopleWorkbook(seed(), new Date("2026-10-21T15:00:00Z"));
    expect(name).toBe("Signet subject areas 2026-10-21.xlsx");
    expect(rows).toBe(2);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const ws = wb.getWorksheet("Subject areas")!;
    expect(ws.getRow(1).values).toEqual([undefined, "Group", "Subject area", "Line of business", "Owner", "Owner's title", "Backup", "Backup's title", "Comments"]);
    expect(ws.getRow(3).getCell(4).value).toBe("Shivam Raykhere");
    const text = JSON.stringify(ws.getSheetValues());
    expect(text).not.toContain("555-0101");
    expect(text).not.toContain("@example.com");
  });
});
