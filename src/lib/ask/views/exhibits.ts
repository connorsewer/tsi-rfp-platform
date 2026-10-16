import { eq } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { rfp_opportunities } from "@/lib/domain/schema";
import { exhibitsOf, versionsOf, type ExhibitView } from "@/lib/exhibits/read";
import { peopleNames } from "@/lib/people/roster";
import { actorName } from "@/lib/shell/people";
import { outside } from "../untrusted";
import { defineView } from "../view";

/**
 * D-222. An exhibit as Ask reads it. A file's name came with the file, often from a buyer, so it
 * comes back marked (`ask_file`), as an attached file's name does.
 */
export function exhibitWords(db: Db, e: ExhibitView, name: (id: string) => string) {
  return {
    exhibit_id: e.exhibit_id,
    number: e.number,
    name: outside("ask_file", e.name),
    type: e.kind === "other" ? e.ext.replace(/^\./, "").toUpperCase() || "file" : e.kind,
    size_bytes: e.size_bytes,
    version: e.version.n,
    // Each version by the id exhibit_use_version takes, newest first.
    versions: versionsOf(db, e.exhibit_id).map((v) => ({ id: v.version_id, n: v.n, in_use: v.version_id === e.version.version_id, added_by: name(v.added_by), added_at: v.added_at })),
    tied_to: e.ties.map((t) => t.label),
    from_library: e.from_library,
    added_by: name(e.added_by),
    added_at: e.added_at,
  };
}

/** Every exhibit on the RFP as Ask reads it, with the names it needs. */
export function exhibitsForAsk(db: Db, rfp_id: string, rows = exhibitsOf(db, rfp_id)) {
  const roster = peopleNames(db);
  return rows.map((e) => exhibitWords(db, e, (id) => actorName(id, roster)));
}

/**
 * Exhibits: TSI's own files that go in with the response, each
 * numbered by where the response first refers to it, with the requirements it is tied to.
 */
export const exhibitsPageView = defineView({
  route: "/rfps/[rfp_id]/exhibits",
  title: "Exhibits",
  read: ({ db, params }) => {
    const { rfp_id } = params;
    if (!db.select({ id: rfp_opportunities.rfp_id }).from(rfp_opportunities).where(eq(rfp_opportunities.rfp_id, rfp_id)).get()) return null;
    const rows = exhibitsOf(db, rfp_id);
    return { exhibits: rows.length, not_used_yet: rows.filter((e) => !e.ties.length).length, rows: exhibitsForAsk(db, rfp_id, rows) };
  },
});
