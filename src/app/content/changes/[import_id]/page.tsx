import Link from "next/link";
import { notFound } from "next/navigation";
import { ChangesReview } from "@/components/export/changes-review";
import { formatDateTime } from "@/components/rfp/dates";
import { PageHeader } from "@/components/tsi/page-header";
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
    <div className="flex max-w-[76ch] flex-col gap-3">
      <PageHeader
        title={<>Changes from {view.import.file_name}</>}
        meta={
          <>
            Uploaded by {view.import.uploaded_by_name} {formatDateTime(view.import.uploaded_at)} · {view.import.summary.found} {view.import.summary.found === 1 ? "entry" : "entries"} in the file, {view.import.summary.unchanged} unchanged ·{" "}
            <Link href="/content" className="text-link underline decoration-link/40 underline-offset-2 hover:decoration-link outline-none focus-visible:focus-ring rounded-xs">
              Back to the Library
            </Link>
          </>
        }
      />
      <p className="text-table text-muted-foreground">Accepting a change to an approved entry sends it back to review, the same as an edit in the app.</p>
      <ChangesReview rows={view.rows} decide={decideLibraryChange} />
    </div>
  );
}
