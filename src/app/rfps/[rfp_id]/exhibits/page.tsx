import { ExhibitsView } from "@/components/exhibits/exhibits-view";
import { getDb } from "@/lib/domain/db";
import { exhibitsOf, questionsOf } from "@/lib/exhibits/read";
import { isRetired } from "@/lib/domain/trust-sets";
import { libraryDocuments } from "@/lib/library/artifact-match";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { showViewerTimes } from "@/lib/shell/viewer-zone";

export const metadata = { title: "Exhibits · TSI RFX" };
export const dynamic = "force-dynamic";

/**
 * D-222: the RFP's exhibits, beside Activity. TSI's own files that go in with the response, each
 * numbered by where the response first refers to it, with what it is tied to.
 */
export default async function ExhibitsPage({ params }: PageProps<"/rfps/[rfp_id]/exhibits">) {
  await showViewerTimes();
  const { rfp_id } = await params;
  const db = getDb();
  const rows = exhibitsOf(db, rfp_id);
  const known = peopleNames(db);
  const names = Object.fromEntries([...new Set(rows.map((r) => r.added_by))].map((a) => [a, actorName(a, known)]));
  const library = libraryDocuments(db)
    .filter((d) => !isRetired(d.trust_status))
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((d) => ({ content_item_id: d.content_item_id, title: d.title, meta: [d.doc_type_label, d.entity, d.version].filter(Boolean).join(" · ") }));
  return <ExhibitsView rfpId={rfp_id} rows={rows} questions={questionsOf(db, rfp_id)} library={library} names={names} />;
}
