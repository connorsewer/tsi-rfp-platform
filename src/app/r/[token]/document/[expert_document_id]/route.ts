import { eq } from "drizzle-orm";
import { getDb } from "@/lib/domain/db";
import { expert_documents } from "@/lib/domain/schema";
import { storedPdf } from "@/lib/extract/source-pages";
import { expertLinkByToken, linkCovers, pageLapsed } from "@/lib/review/expert-page";

export const dynamic = "force-dynamic";

/**
 * D-270. The file a document was sent from, for the expert the link names: only a document sent to
 * that person (on that RFP, when the link is one RFP's; D-273), only while the link works, and only
 * the file the document names, never a path from the request.
 */
export async function GET(_request: Request, ctx: RouteContext<"/r/[token]/document/[expert_document_id]">) {
  const { token, expert_document_id } = await ctx.params;
  const db = getDb();
  const link = expertLinkByToken(db, token);
  if (!link || link.status === "revoked" || pageLapsed(link)) return text("This link does not open files any more.", 404);
  const doc = db.select().from(expert_documents).where(eq(expert_documents.expert_document_id, expert_document_id)).get();
  if (!doc || !linkCovers(link, doc) || !doc.package_item_id) return text("That file is not on this link.", 404);
  const pdf = storedPdf(db, doc.rfp_id, doc.package_item_id);
  if (!pdf) return text("This file opens only as a PDF here. Ask the person who sent it for a copy.", 404);
  const ascii = pdf.name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(new Uint8Array(pdf.bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.bytes.length),
      "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(pdf.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

const text = (message: string, status: number) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
