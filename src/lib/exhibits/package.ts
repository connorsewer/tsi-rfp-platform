import fs from "node:fs";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/domain/db";
import { exhibit_versions, rfp_exhibits } from "@/lib/domain/schema";
import { exhibitsOf, type ExhibitKind } from "./read";
import { versionBytes } from "./store";
import { count } from "@/lib/format/count";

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
  /** The requirements it is tied to, by id and as their pages call them. */
  requirement_ids: string[];
  for: string[];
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
        for: e.ties.map((t) => t.label),
      },
    ];
  });
}

/** The ones that go beside the Word document as files: everything but a picture, whose file is still on the volume. */
export function besideTheDocument(exhibits: readonly PackageExhibit[]): Array<PackageExhibit & { bytes: Buffer }> {
  return exhibits.flatMap((e) => {
    if (e.kind === "image") return [];
    const bytes = versionBytes(e);
    return bytes ? [{ ...e, bytes }] : [];
  });
}

/** "See Exhibit 2." / "See Exhibits 2 and 3." / "See Exhibits 1, 2 and 4.", or null for none. */
export function seeExhibits(numbers: readonly number[]): string | null {
  const ns = [...new Set(numbers)].sort((a, b) => a - b);
  if (!ns.length) return null;
  if (ns.length === 1) return `See Exhibit ${ns[0]}.`;
  return `See Exhibits ${ns.slice(0, -1).join(", ")} and ${ns.at(-1)}.`;
}

/** The exhibit numbers each requirement refers to, for "See Exhibit N." after its answer. */
export function exhibitNumbersByRequirement(exhibits: readonly PackageExhibit[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const e of exhibits) for (const r of e.requirement_ids) out.set(r, [...(out.get(r) ?? []), e.number]);
  return out;
}

/** What the Export page says the package does with its exhibits. */
export function packageWords(exhibits: readonly PackageExhibit[]): string {
  const file = exhibits.find((e) => e.kind !== "image");
  const pictures = exhibits.some((e) => e.kind === "image");
  const head = `${count(exhibits.length, "exhibit")} tied to questions. Each answer says \u201cSee Exhibit N.\u201d`;
  if (!file) return `${head} The pictures go in the Word document.`;
  const named = `named like \u201c${packageName(file.number, "name", file.file_name.split(".").pop() ?? "pdf")}\u201d`;
  if (!pictures) return `${head} The files go in the .zip, ${named}.`;
  return `${head} Pictures go in the Word document; other files go in the .zip, ${named}.`;
}
