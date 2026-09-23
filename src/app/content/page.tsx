import { LibraryView } from "@/components/library/library-view";
import Link from "next/link";
import { UploadCopy } from "@/components/export/upload-copy";
import { NewEntry } from "@/components/library/new-entry";
import { documentImportsFor } from "@/lib/export/upload";
import { createEntry, uploadLibraryCopy } from "./actions";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { parseLibraryParams } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
import { ownerSuggestions } from "@/lib/library/owner-suggest";
import { SEARCH_LIMIT, searchLibrary } from "@/lib/library/search";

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
      health={{ ...libraryHealth(db, now), suggestedOwners: ownerSuggestions(db, now).suggested }}
      origins={origins}
      roster={roster}
      nowIso={now.toISOString()}
      initialSearch={q ? { q, hits: searchLibrary(db, q), limit: SEARCH_LIMIT } : null}
      newEntry={[
        ...pending.slice(0, 1).map((u) => (
          <Link key="pending" href={`/content/changes/${u.document_import_id}`} className="text-[13px] text-link underline decoration-link/40 underline-offset-2 hover:decoration-link">
            {u.pending} {u.pending === 1 ? "change" : "changes"} from Word to review
          </Link>
        )),
        <UploadCopy key="upload" upload={uploadLibraryCopy} label="Upload from Word" />,
        <NewEntry key="new-entry" create={createEntry} />,
      ]}
    />
  );
}
