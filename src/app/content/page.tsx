import { cookies } from "next/headers";
import { LibraryView } from "@/components/library/library-view";
import { TextLink } from "@/components/tsi/text-link";
import { AddMenu } from "@/components/library/add-menu";
import { DraftAnswerLink } from "@/components/library/draft-answer-link";
import { documentImportsFor } from "@/lib/export/upload";
import { addDocument, addProposal, createEntry, runLibraryCleanup, uploadLibraryCopy } from "./actions";
import { CleanupLine } from "@/components/library/cleanup-line";
import { cleanupStatus } from "@/lib/library/cleanup-run";
import { getDb } from "@/lib/domain/db";
import { people, rfp_opportunities } from "@/lib/domain/schema";
import { parseLibraryParams } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
import { librarySearch } from "@/lib/library/search";
import { PREF_COOKIES } from "@/lib/shell/prefs";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";
import { notPractice } from "@/lib/tour/practice-scope";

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
  const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  return (
    <LibraryView
      rows={rows}
      health={libraryHealth(db, now)}
      roster={roster}
      nowIso={now.toISOString()}
      initialLayout={layout}
      initialSearch={q ? librarySearch(db, q) : null}
      // A server-made element passed as a prop and rendered beside siblings needs its own key, or React warns in dev.
      cleanup={<CleanupLine key="cleanup" status={cleanup} run={canWrite ? runLibraryCleanup : undefined} />}
      // A viewer reads the library; adding and the Word changes to review are a writer's.
      newEntry={canWrite && [
        ...pending.slice(0, 1).map((u) => (
          <TextLink key="pending" href={`/content/changes/${u.document_import_id}`} className="self-center text-table">
            {u.pending} {u.pending === 1 ? "change" : "changes"} from Word to review
          </TextLink>
        )),
        <DraftAnswerLink key="draft" />,
        <AddMenu key="add" create={createEntry} add={addDocument} upload={uploadLibraryCopy} addProposal={addProposal} buyers={buyers} untagged={cleanup.changed + cleanup.untagged} reread={cleanup.reread} />,
      ]}
    />
  );
}
