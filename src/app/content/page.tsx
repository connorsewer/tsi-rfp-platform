import { LibraryView } from "@/components/library/library-view";
import { NewEntry } from "@/components/library/new-entry";
import { createEntry } from "./actions";
import { getDb } from "@/lib/domain/db";
import { people } from "@/lib/domain/schema";
import { parseLibraryParams } from "@/lib/library/facets";
import { libraryHealth, loadLibraryRows } from "@/lib/library/load";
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
  const roster = Object.fromEntries(db.select({ id: people.person_id, name: people.name }).from(people).all().map((p) => [p.id, p.name]));
  return (
    <LibraryView
      rows={rows}
      health={libraryHealth(db, now)}
      origins={origins}
      roster={roster}
      nowIso={now.toISOString()}
      initialSearch={q ? { q, hits: searchLibrary(db, q), limit: SEARCH_LIMIT } : null}
      newEntry={<NewEntry key="new-entry" create={createEntry} />}
    />
  );
}
