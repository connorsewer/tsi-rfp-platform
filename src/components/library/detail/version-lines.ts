import type { Db } from "@/lib/domain/db";
import type { ContentDetail } from "@/lib/library/detail";
import { contentVersions } from "@/lib/library/edit";
import { actorName } from "@/lib/shell/people";
import { originLabel, shortDate } from "../labels";
import type { VersionLine } from "./content-editor";

/** An entry's versions as the editor's History lists them. Used by the entry page and the review page (D-060). */
export function versionLines(db: Db, item: ContentDetail["item"], roster: Map<string, string>): VersionLine[] {
  const HOW = { import: `Imported from ${originLabel(item.origin)}`, app: "Edited", review_link: "Edited through a review link", document_import: "Accepted from an uploaded document", ask: "Saved from Ask" } as const;
  const versions = contentVersions(db, item.content_item_id);
  return versions.length
    ? versions.map((v) => ({
        version: v.version,
        who: v.via === "import" ? "the import" : actorName(v.actor_id, roster),
        at: shortDate(v.created_at) ?? "",
        how: v.via === "app" && v.version === 1 ? "Written" : HOW[v.via],
        note: v.note,
        title: v.title,
        body: v.body,
      }))
    : [{ version: item.version, who: "the import", at: shortDate(item.created_at) ?? "", how: HOW.import, note: null, title: item.title, body: item.content_text_or_reference }];
}

/** A shelf document's text is read from its file, so the file is what changes, not this text. */
export const isEditable = (item: ContentDetail["item"]) => item.origin !== "document_library";
