import { LibraryUsedView } from "@/components/write/library-used";
import { getDb } from "@/lib/domain/db";
import { libraryUsed } from "@/lib/draft/library-used";
import { people } from "@/lib/domain/schema";
import { sendForReview, sendToOwners } from "./actions";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Library used · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * docs/ui/pages/write-library-used.md (WO-UI-25). Write › Library used, under /drafting
 * until the Wave 2 route move (WO-UI-21).
 */
export default async function LibraryUsedPage({ params }: PageProps<"/rfps/[rfp_id]/drafting/library">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const { rows, answers } = libraryUsed(db, rfp_id);
  const roster = db.select({ id: people.person_id, name: people.name, title: people.title }).from(people).all();
  return <LibraryUsedView rfpId={rfp_id} rows={rows} answers={answers} people={roster} send={sendForReview} sendOwners={sendToOwners} />;
}
