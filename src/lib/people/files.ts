import type { Db } from "@/lib/domain/db";
import { libraryDocuments } from "@/lib/library/artifact-match";
import { sameName } from "@/lib/library/key-personnel";

export interface PersonFile {
  content_item_id: string;
  title: string;
  kind: "resume" | "bio";
  /** Replaced by a newer copy, retired, or rejected: still on file, but not what a pack would use. */
  current: boolean;
}

/**
 * D-097. Each person's resumes and bios on the People shelf, matched by name the same way key
 * personnel packs match them (D-024), newest first, so People shows what a pack would attach.
 */
export function filesByPerson(db: Db, people: Array<{ person_id: string; name: string }>): Map<string, PersonFile[]> {
  const docs = libraryDocuments(db).filter((d) => (d.doc_type === "resume" || d.doc_type === "bio") && d.person && d.trust_status !== "archived");
  const out = new Map<string, PersonFile[]>();
  for (const p of people) {
    const mine = docs
      .filter((d) => sameName(d.person!, p.name))
      .sort((a, b) => b.version.localeCompare(a.version))
      .map((d) => ({ content_item_id: d.content_item_id, title: d.title, kind: d.doc_type as "resume" | "bio", current: !["superseded", "rejected"].includes(d.trust_status) }));
    if (mine.length) out.set(p.person_id, mine);
  }
  return out;
}
