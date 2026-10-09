import { changesView } from "@/lib/export/changes-view";
import { outside } from "../untrusted";
import { defineView } from "../view";
import { entryWords } from "./library";

/**
 * Library › Changes from Word: what an edited copy of library entries proposes, each change
 * accepted or rejected on its own, and whether it adds a claim TSI can't make. The copy is whoever
 * edited it's to write, so its proposals, the authors it names and the file's name come back
 * marked, and so does an unreviewed import's title. An RFP's upload is that RFP's page, so here it
 * reads as not found, as the page does.
 */
export const libraryChangesView = defineView({
  route: "/content/changes/[import_id]",
  title: "Changes from Word",
  read: ({ db, params }) => {
    const v = changesView(db, params.import_id);
    if (!v || v.import.rfp_id) return null;
    const { import: upload } = v;
    return {
      file: outside("word_upload", upload.file_name),
      uploaded_by: upload.uploaded_by_name,
      uploaded_at: upload.uploaded_at,
      entries_in_file: upload.summary.found,
      unchanged: upload.summary.unchanged,
      changes: v.rows.map((c) => ({
        id: c.change_id,
        // A library copy holds entries only; each row links to its entry's page, /content/<id>.
        entry: { id: c.href.replace(/^\/content\//, ""), title: entryWords(c.trust, c.question) },
        reason: c.reason,
        proposal: outside("word_upload", c.editable),
        authors: outside("word_upload", c.authors.join(", ")),
        base_version: c.base_version,
        current_version: c.current_version,
        // The entry moved on after the copy was downloaded: read the proposal against what's there now.
        moved_on: c.current_text !== null,
        // D-086: claims TSI can't make that the change would add; accepting refuses until they are edited out (see changes.ts).
        blocked: c.blocked,
        decision: c.decision,
        decided_by: c.decided,
        result_version: c.result_version,
      })),
    };
  },
});
