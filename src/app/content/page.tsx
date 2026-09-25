import { LibraryView } from "@/components/library/library-view";
import Link from "next/link";
import { UploadCopy } from "@/components/export/upload-copy";
import { NewEntry } from "@/components/library/new-entry";
import { AddDocument } from "@/components/library/add-document";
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

export const metadata = { title: "Library · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * WO-UI-10, docs/ui/pages/content-home.md. The server sends every item as a lean row once;
 * facets, queue and sort filter on the client from the URL, so a click answers in a frame.
 * Search runs FTS5 on the server (`/content/hits`), debounced.
 */
export default async function LibraryPage({ searchParams }: PageProps<"/content">) {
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
      cleanup={<CleanupLine key="cleanup" status={await cleanupStatus(db)} run={runLibraryCleanup} />}
      newEntry={[
        ...pending.slice(0, 1).map((u) => (
          <Link key="pending" href={`/content/changes/${u.document_import_id}`} className="self-center rounded-xs text-table text-link underline-offset-2 hover:underline focus-visible:focus-ring">
            {u.pending} {u.pending === 1 ? "change" : "changes"} from Word to review
          </Link>
        )),
        <span key="upload" className="@max-xl:hidden">
          <UploadCopy upload={uploadLibraryCopy} label="Upload from Word" labelClassName="@max-3xl:sr-only" />
        </span>,
        <AddDocument key="add-document" add={addDocument} />,
        <NewEntry key="new-entry" create={createEntry} />,
      ]}
    />
  );
}

/** D-101: facts that need a person, for the health line's link to Library › Facts. */
function factsToCheck(db: ReturnType<typeof getDb>): number {
  const c = stewardCounts(db);
  return c.due + c.unowned;
}
