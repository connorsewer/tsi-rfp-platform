// Fixture builders. Generated at test time from installed deps only (`docx`, `exceljs`) —
// no binary fixtures checked in, per WO-ingest's test section.
import fs from "node:fs";
import path from "node:path";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun } from "docx";
import ExcelJS from "exceljs";

export async function makeDocxFixture(destPath: string): Promise<void> {
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Security Questionnaire", heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ children: [new TextRun("This is the first paragraph of the fixture document.")] }),
          new Paragraph({ children: [new TextRun("A second paragraph follows it.")] }),
          new Table({
            rows: [
              new TableRow({
                children: [new TableCell({ children: [new Paragraph("Header A")] }), new TableCell({ children: [new Paragraph("Header B")] })],
              }),
              new TableRow({
                children: [new TableCell({ children: [new Paragraph("Row 1 A")] }), new TableCell({ children: [new Paragraph("Row 1 B")] })],
              }),
            ],
          }),
          new Paragraph({ children: [new TextRun("A closing paragraph after the table.")] }),
        ],
      },
    ],
  });
  const buffer = await Packer.toBuffer(doc);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buffer);
}

/** Sheet "Questionnaire": column B (Question) is filled, column C (Answer) is empty — the shape `questionnaireLayoutForFile` is meant to detect. */
export async function makeXlsxFixture(destPath: string): Promise<void> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Questionnaire");
  sheet.addRow(["ID", "Question", "Answer"]);
  sheet.addRow([1, "Describe your security program.", ""]);
  sheet.addRow([2, "List your certifications.", ""]);
  sheet.addRow([3, "What is your uptime SLA?", ""]);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  await workbook.xlsx.writeFile(destPath);
}
