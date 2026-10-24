import { picturesOf } from "@/lib/exhibits/word-pictures";
import { changesView } from "@/lib/export/changes-view";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * D-178. Export › Changes from Word: what an edited working copy brought back for this RFP's
 * answers, each change waiting, accepted or rejected on its own, and whether it adds a claim TSI
 * can't make. D-233: each picture the file changed, added or took out, which only a person decides
 * on this page (`word_picture_decide` is the page's own). The questions are the buyer's; the file, its edited words and the authors its tracked
 * changes name are whoever edited it's; an unreviewed import's title is its document's. All come
 * back marked.
 */
export const wordChangesView = defineView({
  route: "/rfps/[rfp_id]/export/changes/[import_id]",
  title: "Changes from Word",
  read: ({ db, params }) => {
    const v = changesView(db, params.import_id);
    if (!v || v.import.rfp_id !== params.rfp_id) return null;
    const { import: upload, rows } = v;
    return {
      file: outside("word_upload", upload.file_name),
      uploaded_by: upload.uploaded_by_name,
      uploaded_at: upload.uploaded_at,
      answers_in_the_file: upload.summary.found,
      unchanged: upload.summary.unchanged,
      changed: upload.summary.changed,
      tags_not_known: upload.summary.unknown,
      waiting: rows.filter((c) => c.decision === "pending").length,
      changes: rows.map((c) => ({
        id: c.change_id,
        on: c.target_type === "response_item" ? { answer: c.label, question: outside("buyer_file", c.question) } : c.target_type === "proposal_field" ? { proposal: c.question } : { entry: entryWords(c.trust, c.question) },
        proposal: outside("word_upload", c.editable),
        authors: c.authors.length ? outside("word_upload", c.authors.join(", ")) : null,
        base_version: c.base_version,
        current_version: c.current_version,
        // The answer moved on after the copy was downloaded: read the proposal against what's there now.
        moved_on: c.current_text !== null,
        // D-086: claims TSI can't make that the change would add; accepting refuses until they are edited out (see changes.ts).
        blocked: c.blocked,
        decision: c.decision,
        decided_by: c.decided,
        saved_as_version: c.result_version,
      })),
      // A graphic's name came with its file; a picture's name in the copy is whoever edited it's.
      pictures: picturesOf(db, params.import_id).map((p) => ({
        answer: p.label,
        kind: p.kind,
        graphic: p.exhibit ? outside("ask_file", p.exhibit.name) : null,
        in_the_file: p.name ? outside("word_upload", p.name) : null,
        decision: p.decision,
      })),
    };
  },
});
