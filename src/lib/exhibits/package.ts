import fs from "node:fs";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions, rfp_exhibits } from "@/lib/domain/schema";
import { buyerRefsOf, type BuyerRef } from "@/lib/extract/row-name";
import { exhibitsOf, type ExhibitKind } from "./read";

/**
 * D-238 (SD-PR3). The exhibits that go out with the response: every exhibit tied to a requirement,
 * by its number. A picture goes into the Word document under Exhibits; any other file goes in the
 * package beside it as "Exhibit 2 - name.pdf". An exhibit tied to nothing, or a graphic only inside
 * answers, isn't one (it has no place in the response to be referred from).
 */

export interface PackageExhibit {
  exhibit_id: string;
  number: number;
  name: string;
  kind: ExhibitKind;
  /** The version in use: what the package carries. */
  version_id: string;
  sha256: string;
  stored_path: string;
  size_bytes: number;
  /** Its name in the package, "Exhibit 2 - Financial statements 2025.pdf". */
  file_name: string;
  /** The requirements it is tied to, by id and as the buyer reads them (D-660). */
  requirement_ids: string[];
  for: BuyerRef[];
}

/** A name with no path in it and no character a file system refuses, short enough for a zip. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);

/** "Exhibit 2 - Financials.pdf": the exhibit's own name, with its file type once. */
export function packageName(number: number, name: string, ext: string): string {
  const e = ext.startsWith(".") ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const base = safe(name.toLowerCase().endsWith(e) ? name.slice(0, -e.length) : name) || "file";
  return `Exhibit ${number} - ${base}${e}`;
}

/** Its file is on the volume at the size it was stored: what goes out is what was added. */
const readable = (v: { stored_path: string; size_bytes: number }) => {
  try {
    return fs.statSync(v.stored_path).size === v.size_bytes;
  } catch {
    return false;
  }
};

/**
 * The RFP's tied exhibits in number order, each with the file its version in use keeps. One whose file
 * can't be read is left out everywhere (the Word document, the .zip, the checksum), so nothing is promised
 * that isn't there.
 */
export function packageExhibits(db: Db, rfp_id: string): PackageExhibit[] {
  const tied = exhibitsOf(db, rfp_id).filter((e): e is typeof e & { number: number } => e.number !== null && e.ties.length > 0);
  if (!tied.length) return [];
  const versions = new Map(
    db
      .select({ v: exhibit_versions })
      .from(exhibit_versions)
      .innerJoin(rfp_exhibits, eq(rfp_exhibits.version_id, exhibit_versions.version_id))
      .where(and(eq(rfp_exhibits.rfp_id, rfp_id), isNull(rfp_exhibits.taken_off_at), inArray(rfp_exhibits.exhibit_id, tied.map((e) => e.exhibit_id))))
      .all()
      .map(({ v }) => [v.version_id, v] as const),
  );
  const refs = buyerRefsOf(db, rfp_id, tied.flatMap((e) => e.ties.map((t) => t.requirement_id)));
  return tied.flatMap((e) => {
    const v = versions.get(e.version.version_id);
    if (!v || !readable(v)) return [];
    return [
      {
        exhibit_id: e.exhibit_id,
        number: e.number,
        name: e.name,
        kind: e.kind,
        version_id: v.version_id,
        sha256: v.sha256,
        stored_path: v.stored_path,
        size_bytes: v.size_bytes,
        file_name: packageName(e.number, e.name, v.ext),
        requirement_ids: e.ties.map((t) => t.requirement_id),
        for: e.ties.flatMap((t) => refs.get(t.requirement_id) ?? []),
      },
    ];
  });
}
