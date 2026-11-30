import { eq } from "drizzle-orm";
import { z } from "zod";
import { defineAction, type ActionPreview } from "@/lib/actions/define";
import { digest } from "@/lib/actions/preview";
import { refuse, type ActionRefusal } from "@/lib/actions/refusal";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { cleanFormat, DOCUMENT_FORMAT, FORMAT_FONTS, formatLine, MAX_SIZE_PT, MIN_SIZE_PT, SIZE_SCOPES, TEMPLATE_FORMAT, type DocumentFormat } from "@/lib/export/format/format";
import { rfpFormat, setRfpFormat, undoFormatSet } from "./format";

/**
 * D-575. Setting an RFP's document format, defined once for the page and for Ask. Each field left
 * out or null keeps what it says now; `reset` puts the template's format back first. Undo puts the
 * format back as it was (`FORMAT_REVERSERS`).
 */

const margins = DOCUMENT_FORMAT.shape.margins_in;

const Input = z.object({
  rfp_id: z.string().min(1).describe("The RFP's id."),
  reset: z.boolean().nullish().describe("true puts the whole format back to the template's first, before any field below; or null to leave it."),
  font: z.enum(FORMAT_FONTS).nullish().describe(`The font for every word of the response documents: one of ${FORMAT_FONTS.join(", ")}; or null to keep it.`),
  size_pt: z.number().min(MIN_SIZE_PT).max(MAX_SIZE_PT).multipleOf(0.5).nullish().describe('The smallest text size in points (an RFP\'s "at least 12 point" is 12); larger text such as headings stays larger. Or null to keep it.'),
  size_scope: z.enum(SIZE_SCOPES).nullish().describe("body_text (the team's practice) raises every word but headers and footers, which keep their standard size; all_text raises headers and footers too. Or null to keep it."),
  line_spacing: z.number().min(1).max(3).multipleOf(0.05).nullish().describe("Body line spacing: 1 single, 1.5, 2 double; or null to keep it."),
  margins_in: margins.nullish().describe("Page margins in inches (top, right, bottom, left), on every page but the cover; or null to keep them."),
});
type Input = z.output<typeof Input>;

const rfpExists = (db: Db, rfp_id: string) => !!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();

/** The format after the change: what the input names, over the format as it stands. */
export function nextFormat(now: DocumentFormat, i: Omit<Input, "rfp_id">): DocumentFormat {
  const base = i.reset ? TEMPLATE_FORMAT : now;
  return cleanFormat({
    font: i.font ?? base.font,
    size_pt: i.size_pt ?? base.size_pt,
    size_scope: i.size_scope ?? base.size_scope,
    line_spacing: i.line_spacing ?? base.line_spacing,
    margins_in: i.margins_in ?? base.margins_in,
  });
}

function preview(db: Db, i: Input): ActionPreview | ActionRefusal {
  if (!rfpExists(db, i.rfp_id)) return refuse("invalid_input", "No such RFP.");
  const now = rfpFormat(db, i.rfp_id);
  const next = nextFormat(now.format, i);
  if (JSON.stringify(next) === JSON.stringify(now.format) && now.by === "person") return refuse("invalid_input", "The document format is already set that way.");
  return {
    says: formatLine(next) === formatLine(TEMPLATE_FORMAT) ? "Put the response documents back to the template's format" : `Set the response documents to ${formatLine(next)}`,
    shows: { from: formatLine(now.format), to: formatLine(next) },
    versions: { [`format:${i.rfp_id}`]: digest(now.format, now.by) },
  };
}

/** What a change says: the format now, or that the template's is back. */
export function changedWords(f: DocumentFormat): string {
  if (formatLine(f) === formatLine(TEMPLATE_FORMAT)) return "The response documents use the template font and sizes again.";
  if (f.font === null && f.size_pt !== null) return `The response documents use the template font again, ${formatLine(f)}.`;
  return `The response documents use ${formatLine(f)}.`;
}

export const FORMAT_ACTIONS = {
  set_document_format: defineAction({
    name: "set_document_format",
    title: "Set the document format",
    describe: "Sets the font, smallest text size, line spacing and margins of this RFP's Word files, as the RFP asks (for example Arial, at least 12 pt).",
    class: "do",
    who: "writer",
    undo: "reversed",
    input: Input,
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`],
    preview: (i, { db }) => preview(db, i),
    run: (i, { db, principal }): { ok: boolean; message: string; batch?: string } => {
      if (!rfpExists(db, i.rfp_id)) return { ok: false, message: "No such RFP." };
      const now = rfpFormat(db, i.rfp_id);
      const r = setRfpFormat(db, principal, { rfp_id: i.rfp_id, format: nextFormat(now.format, i), by: "person" });
      return r.changed ? { ok: r.ok, message: changedWords(rfpFormat(db, i.rfp_id).format), batch: principal.correlation_id } : { ok: r.ok, message: r.message };
    },
  }),

  /** A format change taken back from its toast on Draft › Proposal: the format before it stands again, Signet's included. */
  set_document_format_undo: defineAction({
    name: "set_document_format_undo",
    title: "Undo a format change",
    class: "line",
    toastOnly: true,
    who: "writer",
    undo: "none",
    input: z.object({ rfp_id: z.string().min(1), batch: z.string().min(1) }),
    refresh: (i) => [`/rfps/${i.rfp_id}/drafting/proposal`],
    run: (i, { db, principal }): { ok: boolean; message: string } => undoFormatSet(db, principal, i),
  }),
};
