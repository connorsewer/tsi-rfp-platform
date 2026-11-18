import { rfpFrame } from "@/lib/rfp/frame";
import { startPage } from "@/lib/rfp/start";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * D-531: Signet Lite's Start page, as the page draws it: the one sentence and button, the answer line, the three tiles
 * and the files with how each was read and what goes back. File names are the buyer's, so they come back marked.
 */
export const startView = defineView({
  route: "/rfps/[rfp_id]/start",
  title: "Start",
  read: ({ db, params }) => {
    const frame = rfpFrame(db, params.rfp_id);
    if (!frame) return null;
    const p = startPage(db, frame);
    return {
      rfp: { rfp_id: p.rfp_id, due: p.due_at, left: p.left, deal_owner: p.owner },
      lead: { state: p.lead.state, sentence: p.lead.title, line: p.lead.line, button: p.lead.primary?.label ?? null, opens: p.lead.primary && "href" in p.lead.primary ? p.lead.primary.href : null },
      answers: p.answers,
      unsure_rows: p.unsure,
      approved: p.tiles.approved,
      sign_off: p.tiles.signoff?.line ?? "No asks yet.",
      go_or_no_go: p.tiles.decision.word,
      files: p.files.map((f) => ({ file: outside("buyer_file", f.name), pages: f.pages, read: f.read, goes_back: f.back })),
    };
  },
});
