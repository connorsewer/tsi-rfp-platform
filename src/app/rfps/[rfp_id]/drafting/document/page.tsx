import { Poppins } from "next/font/google";
import { eq } from "drizzle-orm";
import { DocumentView } from "@/components/write/document-view";
import { getDb } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { proposalSettings } from "@/lib/export/proposal/build";
import { TEMPLATES } from "@/lib/export/proposal/templates";
import { me as signedIn } from "@/lib/shell/me";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { documentOf } from "@/lib/write/document";
import { estimatedDraftCostUsd } from "@/lib/draft/batch";
import { usd } from "@/lib/format/money";

/** The brand templates' face (assets/proposal-templates, all Poppins), for "As it prints". */
const poppins = Poppins({ variable: "--font-print", subsets: ["latin"], weight: ["400", "600", "900"], display: "swap" });

export const metadata = { title: "Document · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Draft › Document. The proposal as one page in the order the buyer reads it: each answer
 * under its heading, in the reading face, with what to know about its words in the margin.
 * Writing it happens on Answers; this is where a writer reads flow, repetition and voice, and
 * hands a section to review ("Mark 3.3 ready").
 */
export default async function DocumentPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/document">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const rfp = db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get();
  if (!rfp) return null;
  const signed = await signedIn();
  const { sections } = documentOf(db, rfp_id, [signed.personId, signed.actorId]);
  const perDraft = await estimatedDraftCostUsd(db, rfp_id);
  const template = TEMPLATES[proposalSettings(db, rfp_id).settings.template];
  return (
    <div className={poppins.variable}>
      <DocumentView rfpId={rfp_id} sections={sections} template={template.brand} canWrite={signed.role !== "viewer"} draftCost={perDraft ? `about ${usd(perDraft)}` : null} />
    </div>
  );
}
