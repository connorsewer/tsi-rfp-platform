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
import { writerBrief } from "@/lib/write/brief";
import { estimatedDraftCostUsd } from "@/lib/draft/batch";
import { usd } from "@/lib/format/money";
import { SelectionBar, type AnswerExperts } from "@/components/write/selection-bar";
import { askOn } from "@/lib/ask/flag";
import { rfpLob } from "@/lib/people/directory";
import { ownedDomains, routeToOwner } from "@/lib/review/sme";
import { reviseAnswer, undoRevision } from "../actions";
import { approveQuestionDispatch, draftQuestion } from "../../review/actions";

/** The brand templates' face (assets/proposal-templates, all Poppins), for "As it prints". */
const poppins = Poppins({ variable: "--font-print", subsets: ["latin"], weight: ["400", "600", "900"], display: "swap" });

export const metadata = { title: "Document · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * Draft › Document. The proposal as one page in the order the buyer reads it: each answer
 * under its heading, in the reading face, with what to know about its words in the margin.
 * Writing it happens on Answers; this is where a writer reads flow, repetition and voice, and
 * hands a section to review ("Mark 3.3 ready"). Selecting words in an answer brings up the
 * selection bar (W2 part 3) for anyone who can write.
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
  const canWrite = signed.role !== "viewer";
  const cost = perDraft ? `about ${usd(perDraft)}` : null;
  return (
    <div className={poppins.variable}>
      <DocumentView rfpId={rfp_id} sections={sections} template={template.brand} canWrite={canWrite} draftCost={cost} mineFirst={signed.role === "writer"} brief={writerBrief(db, rfp_id)} />
      {canWrite && <Bar rfpId={rfp_id} sections={sections} cost={cost} />}
    </div>
  );
}

/** The selection bar, with who each answer's expert questions go to (as Answers' Ask an expert sheet says). */
function Bar({ rfpId, sections, cost }: { rfpId: string; sections: ReturnType<typeof documentOf>["sections"]; cost: string | null }) {
  const db = getDb();
  const experts: AnswerExperts = {};
  for (const s of sections) for (const b of s.blocks) if (b.kind === "answer" && b.item) experts[b.requirement_id] = b.expert;
  const domains = ownedDomains(db);
  const lob = rfpLob(db, rfpId);
  const askTo: Record<string, string> = {};
  for (const d of domains) {
    const to = routeToOwner(db, d, { lob });
    if (to.person_id) askTo[d] = to.name;
  }
  return <SelectionBar rfpId={rfpId} ask={askOn()} cost={cost} experts={experts} revise={reviseAnswer} undo={undoRevision} domains={domains} askTo={askTo} draft={draftQuestion.bind(null, rfpId)} link={approveQuestionDispatch.bind(null, rfpId)} />;
}
