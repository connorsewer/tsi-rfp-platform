import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { expert_documents, required_artifacts } from "@/lib/domain/schema";
import { storedPdf } from "@/lib/extract/source-pages";
import { cutFormPages } from "@/lib/forms/form-pages";
import { expertLinkByToken, linkCovers, pageLapsed } from "@/lib/review/expert-page";
import { askKind } from "@/lib/review/ask-kinds";

export const dynamic = "force-dynamic";

/**
 * D-412. A form's own pages, for the expert asked to fill it in: only a form send to the person the
 * link names, only while the link works and the send is open, and only the pages stored when the
 * sender linked the form, never pages from the request. The fill-in boxes are kept. A file that
 * cannot be cut goes whole, and the page says which pages are the form.
 */
export async function GET(_request: Request, ctx: RouteContext<"/r/[token]/document/[expert_document_id]/pages">) {
  const { token, expert_document_id } = await ctx.params;
  const db = getDb();
  const link = expertLinkByToken(db, token);
  if (!link || link.status === "revoked" || pageLapsed(link)) return text("This link does not open files any more.", 404);
  const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (!doc || !linkCovers(link, doc) || !askKind(doc.ask_kind).form || !doc.package_item_id || !doc.required_artifact_id) return text("That form is not on this link.", 404);
  if (doc.closed_at) return text("This form was taken back. Ask the person who sent it.", 404);
  const place = db.select({ place: required_artifacts.form_place }).from(required_artifacts).where(eq(required_artifacts.required_artifact_id, doc.required_artifact_id)).get()?.place;
  if (!place || place.package_item_id !== doc.package_item_id) return text("That form is not on this link.", 404);
  const pdf = storedPdf(db, doc.rfp_id, doc.package_item_id);
  if (!pdf) return text("This file opens only as a PDF here. Ask the person who sent it for a copy.", 404);
  const cut = await cutFormPages(pdf.bytes, place.from_page, place.to_page);
  const bytes = cut?.bytes ?? new Uint8Array(pdf.bytes);
  const name = cut ? `${doc.title}.pdf` : pdf.name;
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
