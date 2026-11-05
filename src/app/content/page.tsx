import { cookies } from "next/headers";
import { LibraryView } from "@/components/library/library-view";
import { documentImportsFor } from "@/lib/export/upload";
import { addDocument, addProposal, archiveLibraryView, assignLibraryView, createEntry, runLibraryCleanup, saveLibraryView, uploadLibraryCopy } from "./actions";
import { CleanupLine } from "@/components/library/cleanup-line";
import { cleanupStatus } from "@/lib/library/cleanup-run";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { parseLibraryParams } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
import { librarySearch } from "@/lib/library/search";
import { libraryReviewProgress } from "@/lib/library/review-progress";
import { PREF_COOKIES } from "@/lib/shell/prefs";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { notPractice } from "@/lib/tour/practice-scope";
import { assignablePeople, listViews } from "@/lib/library/views";
import { shownMe } from "@/lib/shell/me";

export const metadata = { title: "Library · Signet" };
export const dynamic = "force-dynamic";

/**
 * WO-UI-10, docs/ui/pages/content-home.md. The server sends every item as a lean row once;
 * facets, queue and sort filter on the client from the URL, so a click answers in a frame.
 * Search runs FTS5 on the server (`/content/hits`), debounced.
 */
export default async function LibraryPage({ searchParams }: PageProps<"/content">) {
  await showViewerTimes();
  const canWrite = await seesWriterEdits();
  const db = getDb();
  const { q } = parseLibraryParams(await searchParams);
  const now = new Date();
  const rows = loadLibraryRows(db);
  const pending = documentImportsFor(db, null).filter((u) => u.pending > 0);
  const cleanup = await cleanupStatus(db);
  const buyers = canWrite ? [...new Set(db.selectDistinct({ name: rfp_opportunities.issuer_name }).from(rfp_opportunities).where(notPractice(rfp_opportunities.rfp_id)).all().map((r) => r.name.trim()).filter(Boolean))].sort() : [];
  // D-258: the layout this person last chose, so the first paint is the right one.
  const layout = (await cookies()).get(PREF_COOKIES.libraryLayout)?.value === "table" ? "table" : "list";
  // D-264: the saved views, and who is looking, for "Assigned to me" and who may change which.
  const viewer = await shownMe();
  const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  return (
    <LibraryView
      rows={rows}
      health={libraryHealth(db, now)}
      progress={libraryReviewProgress(db)}
      roster={roster}
      nowIso={now.toISOString()}
      initialLayout={layout}
      initialSearch={q ? librarySearch(db, q) : null}
      // A server-made element passed as a prop and rendered beside siblings needs its own key, or React warns in dev.
      cleanup={<CleanupLine key="cleanup" status={cleanup} run={canWrite ? runLibraryCleanup : undefined} />}
      // A viewer reads the library; adding and the Word changes to review are a writer's.
      adds={canWrite ? { create: createEntry, add: addDocument, upload: uploadLibraryCopy, addProposal, buyers, untagged: cleanup.changed + cleanup.untagged, reread: cleanup.reread, approver: viewer.role === "super_admin" ? viewer.name : null } : null}
      views={{
        all: listViews(db),
        me: { personId: viewer.personId, actorId: viewer.actorId, role: viewer.role },
        people: canWrite ? assignablePeople(db) : [],
        acts: canWrite ? { save: saveLibraryView, assign: assignLibraryView, archive: archiveLibraryView } : null,
      }}
      pendingChanges={canWrite && pending[0] ? { href: `/content/changes/${pending[0].document_import_id}`, count: pending[0].pending } : null}
    />
  );
}
