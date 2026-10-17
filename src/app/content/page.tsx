import { LibraryView } from "@/components/library/library-view";
import { TextLink } from "@/components/tsi/text-link";
import { AddMenu } from "@/components/library/add-menu";
import { DraftAnswerLink } from "@/components/library/draft-answer-link";
import { documentImportsFor } from "@/lib/export/upload";
import { addDocument, createEntry, runLibraryCleanup, uploadLibraryCopy } from "./actions";
import { CleanupLine } from "@/components/library/cleanup-line";
import { cleanupStatus } from "@/lib/library/cleanup-run";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { parseLibraryParams } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
import { stewardCounts } from "@/lib/facts/stewardship";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { librarySearch } from "@/lib/library/search";
import { showViewerTimes } from "@/lib/shell/viewer-zone";
import { seesWriterEdits } from "@/lib/shell/who-can";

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
  const origins = [...new Set(rows.map((r) => r.origin))];
  const pending = documentImportsFor(db, null).filter((u) => u.pending > 0);
  const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  return (
    <LibraryView
      rows={rows}
      health={{ ...libraryHealth(db, now), suggestedOwners: ownerSuggestions(db, now).suggested, factsToCheck: factsToCheck(db) }}
      origins={origins}
      roster={roster}
      nowIso={now.toISOString()}
      initialSearch={q ? librarySearch(db, q) : null}
      // A server-made element passed as a prop and rendered beside siblings needs its own key, or React warns in dev.
      cleanup={<CleanupLine key="cleanup" status={await cleanupStatus(db)} run={canWrite ? runLibraryCleanup : undefined} />}
      // A viewer reads the library; adding and the Word changes to review are a writer's.
      newEntry={canWrite && [
        ...pending.slice(0, 1).map((u) => (
          <TextLink key="pending" href={`/content/changes/${u.document_import_id}`} className="self-center text-table">
            {u.pending} {u.pending === 1 ? "change" : "changes"} from Word to review
          </TextLink>
        )),
        <DraftAnswerLink key="draft" />,
        <AddMenu key="add" create={createEntry} add={addDocument} upload={uploadLibraryCopy} />,
      ]}
    />
  );
}

/** D-101: facts that need a person, for the health line's link to Library › Facts. */
function factsToCheck(db: ReturnType<typeof getDb>): number {
  const c = stewardCounts(db);
  return c.due + c.unowned;
}
