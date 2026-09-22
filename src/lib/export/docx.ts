import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, ImageRun, Packer, PageNumber,
  Paragraph, ShadingType, TextRun,
} from "docx";
import type { Db } from "@/lib/domain/db";
import { bandFor } from "@/lib/draft/confidence";
import { content_items, requirements, response_items, rfp_opportunities } from "@/lib/domain/schema";
import { exportDir, recordEvent, stamp } from "./paths";

/**
 * WO-export item 1. A TSI-branded Word document of the approved answers, in
 * requirement order, with the sources and the governance checks kept next to
 * each one. Nothing here is a package item: an export is a new file.
 *
 * Brand tokens and the logo rule come from `_system/scripts/tsi_docx.js` in the
 * TSI Marketing workspace: set one dimension on a brand asset and let the other
 * compute, or the logo ships stretched.
 */
const DARK = "001E41", BRIGHT = "4396F6", GREY = "5A6472", INK = "1B2430", RULE = "D6DCE5";
const FONT = "Calibri";
const PAGE_W = 12240, PAGE_H = 15840, MARGIN = 1080;

/** Intrinsic pixels from the PNG IHDR, so the second dimension is derived and never guessed. */
function pngSize(file: string): { w: number; h: number } {
  const head = fs.readFileSync(file).subarray(16, 24);
  return { w: head.readUInt32BE(0), h: head.readUInt32BE(4) };
}

/** Width is set; height follows the real aspect ratio. */
function logoRun(file: string, width: number): ImageRun {
  const { w, h } = pngSize(file);
  return new ImageRun({ type: "png", data: fs.readFileSync(file), transformation: { width, height: width * (h / w) } });
}

const text = (t: string, o: { size?: number; color?: string; bold?: boolean; italics?: boolean } = {}) =>
  new TextRun({ text: t, font: FONT, size: o.size ?? 21, color: o.color ?? INK, bold: o.bold, italics: o.italics });

const para = (t: string, o: Parameters<typeof text>[1] & { after?: number; before?: number } = {}) =>
  new Paragraph({ spacing: { before: o.before ?? 0, after: o.after ?? 120 }, children: [text(t, o)] });

export async function exportApprovedDocx(db: Db, rfp_id: string, actor_id = "export.exportApprovedDocx"): Promise<string> {
  const rfp = db.select().from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) throw new Error(`exportApprovedDocx: no RFP ${rfp_id}`);

  const rows = db
    .select({ requirement: requirements, answer: response_items })
    .from(response_items)
    .innerJoin(requirements, eq(requirements.requirement_id, response_items.requirement_id))
    .where(and(eq(response_items.rfp_id, rfp_id), eq(response_items.status, "approved")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r, _, all) => !all.some((o) => o.answer.requirement_id === r.answer.requirement_id && o.answer.version > r.answer.version)); // latest version only (day-2 E2)

  const answeredIds = new Set(rows.map((r) => r.requirement.requirement_id));
  const open = db
    .select()
    .from(requirements)
    .where(and(eq(requirements.rfp_id, rfp_id), eq(requirements.kind, "question")))
    .orderBy(asc(requirements.ordinal))
    .all()
    .filter((r) => !answeredIds.has(r.requirement_id));

  // One lookup for every cited source, rather than one per answer.
  const citedIds = [...new Set(rows.flatMap((r) => r.answer.source_content_item_ids))];
  const sources = new Map(
    (citedIds.length ? db.select().from(content_items).where(inArray(content_items.content_item_id, citedIds)).all() : [])
      .map((c) => [c.content_item_id, c] as const),
  );

  const logo = path.join(process.cwd(), "public", "brand", "TSI_Primary_White.png");
  const children: Paragraph[] = [
    // The primary logo is white, so it needs the dark blue behind it.
    new Paragraph({
      alignment: AlignmentType.CENTER,
      shading: { type: ShadingType.CLEAR, fill: DARK, color: "auto" },
      spacing: { before: 240, after: 480 },
      children: [logoRun(logo, 190)],
    }),
    new Paragraph({ spacing: { after: 120 }, children: [text(rfp.rfp_name, { size: 40, bold: true, color: DARK })] }),
    para(rfp.issuer_name, { size: 24, color: BRIGHT, bold: true, after: 240 }),
    para(`Generated ${new Date().toLocaleDateString("en-CA")}`, { size: 19, color: GREY, after: 60 }),
    para("Draft responses, approved items only.", { size: 19, color: GREY, after: 480 }),
  ];

  for (const { requirement, answer } of rows) {
    children.push(
      new Paragraph({
        heading: HeadingLevel.HEADING_2,
        spacing: { before: 360, after: 120 },
        children: [text([requirement.source_label, requirement.requirement_text].filter(Boolean).join(" · "), { size: 24, bold: true, color: DARK })],
      }),
    );
    for (const block of answer.response_text.split(/\n{2,}/)) {
      if (block.trim()) children.push(para(block.trim(), { after: 120 }));
    }

    const cited = answer.source_content_item_ids
      .map((id) => sources.get(id))
      .filter((c) => c !== undefined)
      .map((c) => `${c.title} (${c.trust_status.replace(/_/g, " ")})`);
    children.push(para(`Sources: ${cited.length ? cited.join("; ") : "none recorded"}`, { size: 17, color: GREY, italics: true, after: 40 }));

    const counts = { green: 0, amber: 0, red: 0 };
    for (const f of answer.governance_flags) if (f.verdict in counts) counts[f.verdict as keyof typeof counts] += 1;
    const overall = answer.confidence_profile?.overall;
    children.push(
      para(
        `Confidence: ${overall === undefined ? "not scored" : bandFor(overall)}; checks: ${counts.green} green, ${counts.amber} amber, ${counts.red} red.`,
        { size: 17, color: GREY, italics: true, after: 60 },
      ),
    );
  }

  children.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      spacing: { before: 480, after: 120 },
      children: [text("Not yet approved", { size: 30, bold: true, color: DARK })],
    }),
    para(
      open.length === 0
        ? "Every question has an approved answer."
        : `${open.length} ${open.length === 1 ? "question is" : "questions are"} still open. They are listed so a reader can see what this draft does not yet cover.`,
      { size: 19, color: GREY, after: 180 },
    ),
    ...open.map((r) => para(`${[r.source_label, r.requirement_text].filter(Boolean).join(" · ")}`, { size: 19, after: 60 })),
  );

  const doc = new Document({
    styles: { default: { document: { run: { font: FONT, size: 21 } } } },
    sections: [
      {
        properties: { page: { size: { width: PAGE_W, height: PAGE_H }, margin: { top: 1080, bottom: 1000, left: MARGIN, right: MARGIN, footer: 480 } } },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                border: { top: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 8 } },
                children: [
                  // The long company name appears exactly once, here (VoiceDNA).
                  text("© 2026 Transworld Systems Inc.  |  Confidential and proprietary  |  ", { size: 15, color: GREY }),
                  new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 15, color: GREY }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  });

  const file = path.join(exportDir(rfp_id), `${stamp()}-responses.docx`);
  fs.writeFileSync(file, await Packer.toBuffer(doc));

  recordEvent(db, {
    rfp_id,
    event_type: "export.docx_created",
    actor_id,
    correlation_id: `export-${rfp_id}`,
    related_object_type: "export_file",
    metadata: { path: path.relative(process.cwd(), file), approved_count: rows.length, not_yet_approved_count: open.length },
  });
  return file;
}
