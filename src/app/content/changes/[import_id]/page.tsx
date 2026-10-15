import { TextLink } from "@/components/tsi/text-link";
import { notFound } from "next/navigation";
import { ChangesReview } from "@/components/export/changes-review";
import { formatDateTime } from "@/components/rfp/dates";
import { PageHeader } from "@/components/tsi/page-header";
import { Card } from "@/components/tsi/card";
import { getDb } from "@/lib/domain/db";
import { changesView } from "@/lib/export/changes-view";
import { decideLibraryChange } from "../../actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Changes from Word · Library · TSI RFX" };
export const dynamic = "force-dynamic";

/** The changes an edited copy of library entries proposes, each accepted or rejected on its own. */
export default async function LibraryChangesPage({ params }: PageProps<"/content/changes/[import_id]">) {
  await showViewerTimes();
  const { import_id } = await params;
  const view = changesView(getDb(), import_id);
  if (!view || view.import.rfp_id) notFound();
  return (
    <div className="flex max-w-[76ch] flex-col gap-4">
      <PageHeader title="Changes from Word" />
      {/* As on an RFP's Word changes: the file is a card, and its changes follow. */}
      <Card
        id="from-file-h"
        title={view.import.file_name}
        actions={
          <TextLink inline href="/content">
            Back to the Library
          </TextLink>
        }
        bodyClassName="flex flex-col gap-1 p-4 text-table text-pretty text-muted-foreground"
      >
        <p>
          Uploaded by {view.import.uploaded_by_name} {formatDateTime(view.import.uploaded_at)} · {view.import.summary.found} {view.import.summary.found === 1 ? "entry" : "entries"} in the file, {view.import.summary.unchanged} unchanged
        </p>
        {view.rows.length === 0 ? <p>Nothing in it changes an entry.</p> : <p>Accepting a change to an approved entry sends it back to review, the same as an edit in the app.</p>}
      </Card>
      {view.rows.length > 0 && <ChangesReview rows={view.rows} decide={decideLibraryChange} />}
    </div>
  );
}
